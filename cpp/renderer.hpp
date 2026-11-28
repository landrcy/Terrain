#pragma once
#include <cstdint>
#include <cmath>
#include <vector>
#include <memory>
#include <algorithm>
#include "world.hpp"

namespace terrain {

struct BakedChunk {
    static constexpr int RES = 96;  // 96x96 ultra-fast chunk (~0.25ms bake, 36KB -> 4x faster!)
    std::vector<uint32_t> pixels;   // BGRA (alpha < 255 on water pixels for animated water blobs!)
    bool hasWater = false;
    uint64_t lastUsed = 0;
    bool dirty = false;
};

struct HeatWallPalette {
    RGB wall, lip, out;
    float tMesaOnly, tDesert;
};

inline HeatWallPalette getHeatWallPalette(float heat, float moist, int tierLevel, float sunMult) noexcept {
    constexpr RGB tundraW{92, 118, 126},  tundraL{206, 228, 238}, tundraO{42, 60, 72};
    constexpr RGB darkW{38, 58, 32},      darkL{60, 88, 48},      darkO{18, 28, 15};
    constexpr RGB grassW{80, 108, 46},    grassL{114, 150, 66},   grassO{36, 52, 20};
    constexpr RGB mesaW{154, 72, 44},     mesaL{202, 108, 68},    mesaO{76, 32, 18};
    constexpr RGB desertW{194, 134, 86},  desertL{228, 168, 114}, desertO{104, 66, 38};

    float tTundra = smoothstep(-2.8f, -3.7f, heat);
    float tGrass  = smoothstep(-1.75f, -1.25f, heat);
    float tMesa   = smoothstep(1.25f, 1.75f, heat);
    float tDesert = smoothstep(2.25f, 2.75f, heat);
    float dryShift = (0.5f - moist) * (1.0f - tMesa) * (1.0f - tTundra);
    float elev = tierLevel <= -4 ? std::max(0.56f, 0.92f + (tierLevel + 3) * 0.09f)
               : tierLevel <= -2 ? 1.04f : tierLevel == -1 ? 1.02f : tierLevel == 1 ? 0.92f : 1.0f;

    auto mixCol = [&](const RGB& tw, const RGB& dw, const RGB& gw, const RGB& mw, const RGB& dsw, bool useSun) -> RGB {
        RGB c = lerpRGB(dw, tw, tTundra);
        c = lerpRGB(c, gw, tGrass);
        c = lerpRGB(c, mw, tMesa);
        c = lerpRGB(c, dsw, tDesert);
        float m = elev * (useSun ? sunMult : 1.0f);
        return { (c.r + dryShift * 18.0f) * m, (c.g - dryShift * 6.0f) * m, (c.b - dryShift * 10.0f) * m };
    };

    return {
        mixCol(tundraW, darkW, grassW, mesaW, desertW, true),
        mixCol(tundraL, darkL, grassL, mesaL, desertL, true),
        mixCol(tundraO, darkO, grassO, mesaO, desertO, false),
        tMesa * (1.0f - tDesert),
        tDesert
    };
}

// Blazingly fast chunk baker (~0.5-0.8ms/chunk on 1 core!) supporting LOD scale (1 = 384w, 4 = 1536w macro!)
inline std::shared_ptr<BakedChunk> bakeChunkCPU(const World& world, int cx, int cy, int lodScale = 1) {
    auto chunk = std::make_shared<BakedChunk>();
    constexpr int R = BakedChunk::RES;
    const float worldSpan = static_cast<float>(TILE_WORLD * lodScale);
    const float STEP = worldSpan / static_cast<float>(R); // 3.0 at lod=1, 12.0 at lod=4

    chunk->pixels.assign(R * R, packBGRA(120, 120, 110, 255));

    float rad = world.cfg.viewAngle * 3.14159265f / 180.0f;
    float ySquash = clampf(std::sin(rad) / 0.8660254f, 0.25f, 1.0f);
    float wallFactor = std::cos(rad) / 0.5f;
    float hMult = (world.cfg.heightScale * wallFactor) / std::max(0.25f, ySquash);

    float totalMaxH = 0.0f;
    std::array<float, TIERS.size()> cumH{};
    for (size_t t = 0; t < TIERS.size(); ++t) {
        totalMaxH += TIERS[t].h * hMult;
        cumH[t] = totalMaxH;
    }

    int padBotPx = std::max(4, static_cast<int>(std::ceil((totalMaxH + 20.0f) / STEP)));
    int pW = R + 2;
    int pH = R + padBotPx + 2;

    // 1. Sample expensive noise ONCE on a compact 1/3-res coarse grid (~1,024 samples -> ~0.25ms/chunk!)
    constexpr int SUB = 3;
    int cW = (pW + SUB - 1) / SUB + 2;
    int cH = (pH + SUB - 1) / SUB + 2;
    int cLen = cW * cH;

    std::vector<float> cHgt(cLen), cHeat(cLen), cMoist(cLen), cBank(cLen);
    float worldX = static_cast<float>(cx) * worldSpan;
    float worldY = static_cast<float>(cy) * worldSpan;
    float coarseStep = STEP * SUB;

    for (int gy = 0; gy < cH; ++gy) {
        float wy = worldY + (gy * SUB - 1) * STEP;
        int row = gy * cW;
        for (int gx = 0; gx < cW; ++gx) {
            float wx = worldX + (gx * SUB - 1) * STEP;
            float hv = world.sampleHeat(wx, wy);
            float mv = world.sampleMoisture(wx, wy);
            float v  = world.sampleDirtHeight(wx, wy, hv);
            int idx = row + gx;
            cHgt[idx] = v;
            cHeat[idx] = hv;
            cMoist[idx] = mv;
            cBank[idx] = (v < 0.30f) ? world.sampleRiver(wx, wy, v).bank : 0.0f;
        }
    }

    auto sampleCoarse = [&](const std::vector<float>& arr, int px, int py) noexcept -> float {
        float fx = static_cast<float>(px) * (1.0f / SUB);
        float fy = static_cast<float>(py) * (1.0f / SUB);
        int x0 = static_cast<int>(fx);
        int y0 = static_cast<int>(fy);
        float tx = fx - x0;
        float ty = fy - y0;
        int r0 = y0 * cW + x0;
        int r1 = r0 + cW;
        return (arr[r0] * (1.0f - tx) + arr[r0 + 1] * tx) * (1.0f - ty)
             + (arr[r1] * (1.0f - tx) + arr[r1 + 1] * tx) * ty;
    };

    // 2. Fast per-pixel tier evaluation using bilinear coarse fields + exact Voronoi snapping
    int pLen = pW * pH;
    std::vector<int8_t> tierIdx(pLen, -1);
    std::vector<float> topH(pLen, 0.0f);
    std::vector<float> fH(pLen), fHeat(pLen), fMoist(pLen), fBank(pLen);

    for (int py = 0; py < pH; ++py) {
        float wy = worldY + (py - 1) * STEP;
        int row = py * pW;
        for (int px = 0; px < pW; ++px) {
            float wx = worldX + (px - 1) * STEP;
            float v  = sampleCoarse(cHgt, px, py);
            float hv = sampleCoarse(cHeat, px, py);
            float mv = sampleCoarse(cMoist, px, py);
            int i = row + px;
            fH[i] = v;
            fHeat[i] = hv;
            fMoist[i] = mv;
            fBank[i] = sampleCoarse(cBank, px, py);

            float waterLvl = world.getWaterLevel(hv, mv);
            if (v < waterLvl) {
                tierIdx[i] = -2;
                topH[i] = 0.0f;
                if (px >= 1 && px <= R && py >= 1 && py <= R) chunk->hasWater = true;
                continue;
            }

            float effHeat = world.getEffectiveHeat(hv, v);
            float stoneH = v, basaltH = v, bSpike = 0.0f;
            if (lodScale == 1 && v > 0.14f) {
                float scx, scy;
                world.stoneTile.getCellCenter(wx, wy, scx, scy);
                int spx = std::clamp(static_cast<int>((scx - worldX) / STEP) + 1, 0, pW - 1);
                int spy = std::clamp(static_cast<int>((scy - worldY) / STEP) + 1, 0, pH - 1);
                stoneH = sampleCoarse(cHgt, spx, spy);
            }
            if (lodScale == 1 && v > 0.54f) {
                float bcx, bcy;
                world.basaltTile.getCellCenter(wx, wy, bcx, bcy);
                int bpx = std::clamp(static_cast<int>((bcx - worldX) / STEP) + 1, 0, pW - 1);
                int bpy = std::clamp(static_cast<int>((bcy - worldY) / STEP) + 1, 0, pH - 1);
                basaltH = sampleCoarse(cHgt, bpx, bpy);
                bSpike = world.rockNoise.sample(bcx * 0.04f, bcy * 0.04f);
            }

            int8_t bestT = -1;
            float prevM = 99.0f;
            for (size_t t = 0; t < TIERS.size(); ++t) {
                const auto& td = TIERS[t];
                if (td.level == 6 && effHeat > -3.0f) break;
                float rawVal = (lodScale == 1 && td.snap > 0.0f)
                    ? v * (1.0f - td.snap) + (td.tex == TexKind::Basalt ? basaltH : stoneH) * td.snap + (td.spike > 0.0f ? bSpike * td.spike : 0.0f)
                    : v;
                float m = rawVal - td.thresh;
                if (td.level == 6) {
                    float hm = (-3.0f - effHeat) * 0.35f;
                    if (hm < m) m = hm;
                }
                float cl = std::min(m, prevM - 0.004f);
                prevM = cl;
                if (cl > 0.0f) bestT = static_cast<int8_t>(t);
                else break;
            }
            tierIdx[i] = bestT;
            topH[i] = (bestT >= 0) ? cumH[bestT] : 0.0f;
        }
    }

    (void)coarseStep;

    auto shadeTopPixel = [&](int gx, int gy, int8_t tIdx) -> uint32_t {
        int i = gy * pW + gx;
        float wx = worldX + (gx - 1) * STEP;
        float wy = worldY + (gy - 1) * STEP;
        float heat = fHeat[i];
        float moist = fMoist[i];
        float v = fH[i];

        if (tIdx == -2) {
            float waterLvl = world.getWaterLevel(heat, moist);
            float depth = clampf((waterLvl - v) / 0.24f, 0.0f, 1.0f);
            float foam = depth < 0.14f ? (1.0f - depth / 0.14f) : 0.0f;
            float warm = smoothstep(-2.0f, 3.0f, heat);
            float wr = (26.0f + warm * 22.0f) * (1.0f - depth * 0.50f) + foam * 195.0f;
            float wg = (122.0f + warm * 38.0f) * (1.0f - depth * 0.40f) + foam * 125.0f;
            float wb = (172.0f + warm * 10.0f) * (1.0f - depth * 0.26f) + foam * 76.0f;
            uint8_t alpha = foam > 0.25f ? 228 : static_cast<uint8_t>(118.0f + depth * 64.0f);
            return packBGRA(wr, wg, wb, alpha);
        }

        int lx = std::max(0, gx - 1), rx = std::min(pW - 1, gx + 1);
        int uy = std::max(0, gy - 1), dy = std::min(pH - 1, gy + 1);
        float dhdx = (fH[gy * pW + rx] - fH[gy * pW + lx]) * (4.5f / lodScale);
        float dhdy = (fH[dy * pW + gx] - fH[uy * pW + gx]) * (4.5f / lodScale);
        float sun = clampf(-(dhdx * SUN_X + dhdy * SUN_Y), -1.0f, 1.0f);

        TexKind tk = (tIdx >= 0) ? TIERS[tIdx].tex : TexKind::Ground;
        float shadeBias = (tIdx >= 0) ? TIERS[tIdx].shade : -0.10f;

        float r = 0, g = 0, b = 0;
        if (tk == TexKind::Ground) {
            float n1 = world.texNoise.sample(wx * 0.0095f, wy * 0.0095f);
            float n2 = (lodScale == 1) ? world.texNoise.sample(wx * 0.028f + 19.3f, wy * 0.028f - 31.7f) * 0.45f : 0.0f;
            float ripple = (lodScale == 1) ? std::sin(wx * 0.055f + wy * 0.020f + n1 * 2.4f) * 0.65f : 0.0f;
            float strata = (lodScale == 1) ? std::sin(wy * 0.052f + n1 * 3.1f) * 0.7f : 0.0f;

            float tTundra = smoothstep(-2.8f, -3.7f, heat);
            float tGrass  = smoothstep(-1.75f, -1.25f, heat);
            float tMesa   = smoothstep(1.25f, 1.75f, heat);
            float tDesert = smoothstep(2.25f, 2.75f, heat);
            float tMesaOnly = tMesa * (1.0f - tDesert);

            float effMoist = std::min(1.0f, moist + fBank[i] * 0.45f);
            float md = (effMoist - 0.5f) * 2.0f;

            r = 52.0f - md * 6.0f;
            g = 90.0f + md * 10.0f;
            b = 46.0f + md * 4.0f;

            if (tTundra > 0.001f) {
                float sp = smoothstep(-0.12f, 0.36f, n1 * 0.85f + n2 * 0.65f + (tTundra - 0.5f) * 0.45f);
                r += (128.0f + sp * 116.0f - r) * tTundra;
                g += (166.0f + sp * 82.0f  - g) * tTundra;
                b += (152.0f + sp * 100.0f - b) * tTundra;
            }
            r += (112.0f - md * 26.0f - r) * tGrass;
            g += (166.0f + md * 14.0f - g) * tGrass;
            b += (68.0f  - md * 8.0f  - b) * tGrass;
            r += (198.0f - r) * tMesa;
            g += (104.0f - g) * tMesa;
            b += (64.0f  - b) * tMesa;
            r += (234.0f - r) * tDesert;
            g += (174.0f - g) * tDesert;
            b += (118.0f - b) * tDesert;

            if (fBank[i] > 0.12f && (tMesa > 0.1f || tDesert > 0.1f)) {
                float oasis = std::min(0.75f, (fBank[i] - 0.12f) * 1.15f);
                r += (88.0f - r) * oasis;
                g += (154.0f - g) * oasis;
                b += (62.0f - b) * oasis;
            }

            float shade = n1 * 0.72f + n2 + shadeBias;
            float sr = ripple * 13.0f * tDesert;
            float mb = strata * 16.0f * tMesaOnly;
            r += shade * 20.0f + sr + mb * 1.15f + sun * 18.0f;
            g += shade * 18.0f + sr * 0.84f + mb * 0.65f + sun * 15.0f;
            b += shade * 13.0f + sr * 0.60f + mb * 0.42f + sun * 10.0f;
        } else if (tk == TexKind::Snow) {
            float n1 = world.texNoise.sample(wx * 0.009f, wy * 0.009f);
            r = 242.0f + n1 * 10.0f + sun * 14.0f;
            g = 248.0f + n1 * 7.0f  + sun * 10.0f;
            b = 254.0f + n1 * 4.0f  + sun * 4.0f;
        } else {
            uint32_t vp = (tk == TexKind::Basalt)
                ? world.basaltTile.samplePixel(static_cast<int>(wx), static_cast<int>(wy))
                : world.stoneTile.samplePixel(static_cast<int>(wx), static_cast<int>(wy));
            r = static_cast<float>((vp >> 16) & 255u) + sun * 26.0f;
            g = static_cast<float>((vp >> 8) & 255u)  + sun * 26.0f;
            b = static_cast<float>(vp & 255u)         + sun * 23.0f;
        }

        if (tIdx >= 0) {
            const auto& td = TIERS[tIdx];
            r = r * (1.0f - td.tintA) + td.tintR * td.tintA;
            g = g * (1.0f - td.tintA) + td.tintG * td.tintA;
            b = b * (1.0f - td.tintA) + td.tintB * td.tintA;
        }
        return packBGRA(r, g, b, 255);
    };

    // 3. Column-by-column back-to-front 3D extruded cliff painter
    const bool drawOutlines = world.cfg.outlineWidth > 0.1f;
    for (int px = 0; px < R; ++px) {
        int gx = px + 1;
        for (int gy = 1; gy < pH - 1; ++gy) {
            int i = gy * pW + gx;
            int8_t tCur = tierIdx[i];
            float hCur = topH[i];
            int screenYTop = (gy - 1) - static_cast<int>(std::lround(hCur / STEP));

            int8_t tUp   = tierIdx[(gy - 1) * pW + gx];
            int8_t tDown = tierIdx[(gy + 1) * pW + gx];
            int8_t tL    = tierIdx[gy * pW + (gx - 1)];
            int8_t tR    = tierIdx[gy * pW + (gx + 1)];

            if (tCur > tDown && tCur >= 0) {
                float hBelow = topH[(gy + 1) * pW + gx];
                int screenYBot = (gy - 1) - static_cast<int>(std::lround(hBelow / STEP));
                if (screenYBot > screenYTop) {
                    const auto& td = TIERS[tCur];
                    float slopeX = topH[gy * pW + (gx + 1)] - topH[gy * pW + (gx - 1)];
                    float sunMult = clampf(0.95f - slopeX * 0.015f, 0.74f, 1.15f);

                    RGB wCol, lCol, oCol;
                    float tMesaOnly = 0.0f, tDesert = 0.0f;
                    if (td.tex == TexKind::Ground) {
                        auto pal = getHeatWallPalette(fHeat[i], fMoist[i], td.level, sunMult);
                        wCol = pal.wall; lCol = pal.lip; oCol = pal.out;
                        tMesaOnly = pal.tMesaOnly; tDesert = pal.tDesert;
                    } else {
                        wCol = { td.wall.r * sunMult, td.wall.g * sunMult, td.wall.b * sunMult };
                        lCol = { td.lip.r * std::min(1.16f, sunMult * 1.03f), td.lip.g * std::min(1.16f, sunMult * 1.03f), td.lip.b * std::min(1.16f, sunMult * 1.03f) };
                        oCol = td.out;
                    }

                    int wallH = screenYBot - screenYTop;
                    int wxInt = static_cast<int>(worldX + px * STEP);
                    int yStart = std::max(0, screenYTop);
                    int yEnd   = std::min(R - 1, screenYBot);
                    for (int sy = yStart; sy <= yEnd; ++sy) {
                        int dFromTop = sy - screenYTop;
                        RGB c = (dFromTop <= 1) ? lCol : wCol;
                        if (lodScale == 1 && wallH >= 3 && dFromTop > 1) {
                            float frac = static_cast<float>(dFromTop) / static_cast<float>(wallH);
                            if (td.tex == TexKind::Ground) {
                                if (tMesaOnly > 0.35f) {
                                    if (frac > 0.32f && frac < 0.48f) c = lerpRGB(c, {235, 165, 118}, 0.32f * tMesaOnly);
                                    else if (frac > 0.64f && frac < 0.78f) c = lerpRGB(c, {74, 26, 14}, 0.30f * tMesaOnly);
                                } else if (tDesert < 0.45f) {
                                    c = lerpRGB(c, {72, 46, 26}, 0.38f);
                                }
                            } else if (td.tex == TexKind::Basalt) {
                                int colMod = ((wxInt % 11) + 11) % 11;
                                if (colMod == 0) c = { c.r * 0.56f, c.g * 0.56f, c.b * 0.60f };
                                else if (colMod == 2) c = { c.r * 1.14f, c.g * 1.14f, c.b * 1.18f };
                            } else if (td.tex == TexKind::Snow && frac > 0.65f) {
                                c = lerpRGB(c, {84, 128, 172}, 0.25f);
                            }
                        }
                        if (drawOutlines && sy == screenYBot) c = oCol;
                        chunk->pixels[sy * R + px] = packBGRA(c.r, c.g, c.b, 255);
                    }
                }
            }

            if (screenYTop >= 0 && screenYTop < R) {
                bool isRim = drawOutlines && (tCur >= 0) && (tCur > tUp || tCur > tDown || tCur > tL || tCur > tR);
                if (isRim) {
                    const auto& td = TIERS[tCur];
                    RGB oCol = (td.tex == TexKind::Ground)
                        ? getHeatWallPalette(fHeat[i], fMoist[i], td.level, 1.0f).out
                        : td.out;
                    chunk->pixels[screenYTop * R + px] = packBGRA(oCol.r, oCol.g, oCol.b, 255);
                } else {
                    chunk->pixels[screenYTop * R + px] = shadeTopPixel(gx, gy, tCur);
                }
            }
        }
    }

    return chunk;
}

// World-locked seamless drifting water-blob tile (128x128 BGRA, NEVER moves when camera moves!)
class WaterBlobTile {
public:
    static constexpr int SIZE = 128;
    static constexpr float WORLD_SPAN = 512.0f;
    std::array<uint32_t, SIZE * SIZE> pixels{};

    struct Blob { float x0, y0, vx, vy, r, phase, spd; int kind; };
    std::array<Blob, 16> blobs{};

    WaterBlobTile() {
        for (int i = 0; i < 16; ++i) {
            float a = std::fmod(i * 2.39996f, 6.2831853f);
            float spd = 5.0f + (i % 5) * 2.5f;
            blobs[i] = {
                std::fmod(i * 37.1f, static_cast<float>(SIZE)),
                std::fmod(i * 67.3f, static_cast<float>(SIZE)),
                std::cos(a) * spd,
                std::sin(a) * spd,
                19.0f + (i % 4) * 9.0f,
                i * 1.13f,
                0.7f + (i % 3) * 0.35f,
                i % 3
            };
        }
    }

    void update(float tSec) {
        std::array<float, SIZE * SIZE> rr, gg, bb;
        rr.fill(24.0f); gg.fill(104.0f); bb.fill(150.0f);

        for (const auto& b : blobs) {
            float bx = std::fmod(std::fmod(b.x0 + b.vx * tSec, static_cast<float>(SIZE)) + SIZE, static_cast<float>(SIZE));
            float by = std::fmod(std::fmod(b.y0 + b.vy * tSec, static_cast<float>(SIZE)) + SIZE, static_cast<float>(SIZE));
            float rad = b.r * (0.86f + 0.16f * std::sin(tSec * b.spd + b.phase));
            float invR2 = 1.0f / (rad * rad);
            float tr = b.kind == 0 ? 82.0f : (b.kind == 1 ? 44.0f : 12.0f);
            float tg = b.kind == 0 ? 218.0f : (b.kind == 1 ? 174.0f : 62.0f);
            float tb = b.kind == 0 ? 242.0f : (b.kind == 1 ? 212.0f : 102.0f);
            float alpha = b.kind == 2 ? 0.42f : 0.38f;

            int ir = static_cast<int>(std::ceil(rad));
            int cx = static_cast<int>(bx);
            int cy = static_cast<int>(by);
            for (int dy = -ir; dy <= ir; ++dy) {
                int py = ((cy + dy) % SIZE + SIZE) % SIZE;
                float fdy = static_cast<float>(dy);
                for (int dx = -ir; dx <= ir; ++dx) {
                    float d2 = dx * dx + fdy * fdy;
                    if (d2 >= rad * rad) continue;
                    float w = (1.0f - d2 * invR2);
                    w = w * w * alpha;
                    int px = ((cx + dx) % SIZE + SIZE) % SIZE;
                    int idx = py * SIZE + px;
                    rr[idx] += (tr - rr[idx]) * w;
                    gg[idx] += (tg - gg[idx]) * w;
                    bb[idx] += (tb - bb[idx]) * w;
                }
            }
        }
        for (int i = 0; i < SIZE * SIZE; ++i) {
            pixels[i] = packBGRA(rr[i], gg[i], bb[i], 255);
        }
    }
};

} // namespace terrain
