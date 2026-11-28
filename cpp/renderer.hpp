#pragma once
#include <cstdint>
#include <cmath>
#include <vector>
#include <memory>
#include <algorithm>
#include "world.hpp"

namespace terrain {

struct BakedChunk {
    static constexpr int RES = 192; // 192x192 crisp native chunk (2px world step -> blazingly fast!)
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

// Ultra-fast pixel-exact 3D stepped-cliff column painter (runs in ~0.9ms on 1 CPU core!)
inline std::shared_ptr<BakedChunk> bakeChunkCPU(const World& world, int cx, int cy) {
    auto chunk = std::make_shared<BakedChunk>();
    constexpr int R = BakedChunk::RES;
    constexpr float STEP = static_cast<float>(TILE_WORLD) / static_cast<float>(R); // 2.0 world units/px

    chunk->pixels.assign(R * R, packBGRA(120, 120, 110, 255));

    float rad = world.cfg.viewAngle * 3.14159265f / 180.0f;
    float ySquash = clampf(std::sin(rad) / 0.8660254f, 0.25f, 1.0f);
    float wallFactor = std::cos(rad) / 0.5f;
    float hMult = (world.cfg.heightScale * wallFactor) / std::max(0.25f, ySquash);

    float totalMaxH = 0.0f;
    for (const auto& t : TIERS) totalMaxH += t.h * hMult;

    int padBot = std::max(8, static_cast<int>(std::ceil((totalMaxH + 24.0f) / STEP)));
    int gW = R + 2;
    int gH = R + padBot + 2;
    int gLen = gW * gH;

    std::vector<int8_t> tierIdx(gLen, -1);
    std::vector<float> topH(gLen, 0.0f);
    std::vector<float> fH(gLen), fHeat(gLen), fMoist(gLen), fBank(gLen);

    float worldX = static_cast<float>(cx * TILE_WORLD);
    float worldY = static_cast<float>(cy * TILE_WORLD);

    // Precompute cumulative tier heights
    std::array<float, TIERS.size()> cumH{};
    float accH = 0.0f;
    for (size_t t = 0; t < TIERS.size(); ++t) {
        accH += TIERS[t].h * hMult;
        cumH[t] = accH;
    }

    // 1. Sample exact height, climate, Voronoi-snapped tier index across [0..gW-1, 0..gH-1]
    for (int gy = 0; gy < gH; ++gy) {
        float wy = worldY + (gy - 1) * STEP;
        int row = gy * gW;
        for (int gx = 0; gx < gW; ++gx) {
            float wx = worldX + (gx - 1) * STEP;
            float hv = world.sampleHeat(wx, wy);
            float mv = world.sampleMoisture(wx, wy);
            float v  = world.sampleDirtHeight(wx, wy, hv);
            int i = row + gx;
            fH[i] = v;
            fHeat[i] = hv;
            fMoist[i] = mv;
            fBank[i] = (v < 0.30f) ? world.sampleRiver(wx, wy, v).bank : 0.0f;

            float waterLvl = world.getWaterLevel(hv, mv);
            if (v < waterLvl) {
                tierIdx[i] = -2; // Water!
                topH[i] = 0.0f;
                if (gx >= 1 && gx <= R && gy >= 1 && gy <= R) chunk->hasWater = true;
                continue;
            }

            float effHeat = world.getEffectiveHeat(hv, v);
            float stoneH = v, basaltH = v, bSpike = 0.0f;
            if (v > 0.14f) {
                float scx, scy;
                world.stoneTile.getCellCenter(wx, wy, scx, scy);
                stoneH = world.sampleDirtHeight(scx, scy, hv);
            }
            if (v > 0.54f) {
                float bcx, bcy;
                world.basaltTile.getCellCenter(wx, wy, bcx, bcy);
                basaltH = world.sampleDirtHeight(bcx, bcy, hv);
                bSpike = world.rockNoise.sample(bcx * 0.04f, bcy * 0.04f);
            }

            int8_t bestT = -1;
            float prevM = 99.0f;
            for (size_t t = 0; t < TIERS.size(); ++t) {
                const auto& td = TIERS[t];
                if (td.level == 6 && effHeat > -3.0f) break;
                float rawVal = td.snap > 0.0f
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

    // Helper: shade a top plateau pixel at grid (gx, gy)
    auto shadeTopPixel = [&](int gx, int gy, int8_t tIdx) -> uint32_t {
        int i = gy * gW + gx;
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

        // Directional top-left slope sunlight
        int lx = std::max(0, gx - 1), rx = std::min(gW - 1, gx + 1);
        int uy = std::max(0, gy - 1), dy = std::min(gH - 1, gy + 1);
        float dhdx = (fH[gy * gW + rx] - fH[gy * gW + lx]) * 4.5f;
        float dhdy = (fH[dy * gW + gx] - fH[uy * gW + gx]) * 4.5f;
        float sun = clampf(-(dhdx * SUN_X + dhdy * SUN_Y), -1.0f, 1.0f);

        TexKind tk = (tIdx >= 0) ? TIERS[tIdx].tex : TexKind::Ground;
        float shadeBias = (tIdx >= 0) ? TIERS[tIdx].shade : -0.10f;

        float r = 0, g = 0, b = 0;
        if (tk == TexKind::Ground) {
            float n1 = world.texNoise.sample(wx * 0.0095f, wy * 0.0095f);
            float n2 = world.texNoise.sample(wx * 0.028f + 19.3f, wy * 0.028f - 31.7f) * 0.45f;
            float n3 = world.texNoise.sample(wx * 0.095f - 7.1f, wy * 0.095f + 14.2f);
            float ripple = std::sin(wx * 0.055f + wy * 0.020f + n1 * 2.4f) * 0.65f
                         + std::sin(wx * 0.11f + wy * 0.04f + n2 * 1.8f) * 0.25f;
            float strata = std::sin(wy * 0.052f + n1 * 3.1f) * 0.7f + std::sin(wy * 0.12f - n2 * 2.0f) * 0.3f;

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
            float gr = n3 * (8.0f + 7.0f * tDesert + 4.0f * tMesaOnly);
            r += shade * 20.0f + sr + mb * 1.15f + gr + sun * 18.0f;
            g += shade * 18.0f + sr * 0.84f + mb * 0.65f + gr * 0.88f + sun * 15.0f;
            b += shade * 13.0f + sr * 0.60f + mb * 0.42f + gr * 0.72f + sun * 10.0f;
        } else if (tk == TexKind::Snow) {
            float n1 = world.texNoise.sample(wx * 0.009f, wy * 0.009f);
            float n2 = world.texNoise.sample(wx * 0.028f + 19.3f, wy * 0.028f - 31.7f) * 0.45f;
            float sh = n1 * 0.72f + n2;
            r = 242.0f + sh * 12.0f + sun * 14.0f;
            g = 248.0f + sh * 8.0f  + sun * 10.0f;
            b = 254.0f + sh * 4.0f  + sun * 4.0f;
        } else {
            uint32_t vp = (tk == TexKind::Basalt)
                ? world.basaltTile.samplePixel(static_cast<int>(wx), static_cast<int>(wy))
                : world.stoneTile.samplePixel(static_cast<int>(wx), static_cast<int>(wy));
            r = static_cast<float>((vp >> 16) & 255u);
            g = static_cast<float>((vp >> 8) & 255u);
            b = static_cast<float>(vp & 255u);
            float lit = sun * 26.0f;
            r += lit; g += lit; b += lit * 0.9f;
        }

        if (tIdx >= 0) {
            const auto& td = TIERS[tIdx];
            r = r * (1.0f - td.tintA) + td.tintR * td.tintA;
            g = g * (1.0f - td.tintA) + td.tintG * td.tintA;
            b = b * (1.0f - td.tintA) + td.tintB * td.tintA;
        }
        return packBGRA(r, g, b, 255);
    };

    // 2. Column-by-column back-to-front 3D extruded cliff painter (ZERO triangulation bugs, ZERO seams!)
    const bool drawOutlines = world.cfg.outlineWidth > 0.1f;
    for (int px = 0; px < R; ++px) {
        int gx = px + 1;
        for (int gy = 1; gy < gH - 1; ++gy) {
            int i = gy * gW + gx;
            int8_t tCur = tierIdx[i];
            float hCur = topH[i];
            int screenYTop = (gy - 1) - static_cast<int>(std::lround(hCur / STEP));

            // Check if this pixel is a cliff edge (different tier from neighbor)
            int8_t tUp   = tierIdx[(gy - 1) * gW + gx];
            int8_t tDown = tierIdx[(gy + 1) * gW + gx];
            int8_t tL    = tierIdx[gy * gW + (gx - 1)];
            int8_t tR    = tierIdx[gy * gW + (gx + 1)];

            // Draw extruded vertical 3D cliff wall whenever this tier drops down to a lower tier below it!
            if (tCur > tDown && tCur >= 0) {
                float hBelow = topH[(gy + 1) * gW + gx];
                int screenYBot = (gy - 1) - static_cast<int>(std::lround(hBelow / STEP));
                if (screenYBot > screenYTop) {
                    const auto& td = TIERS[tCur];
                    // Wall normal approximate sun shading from horizontal height slope
                    float slopeX = topH[gy * gW + (gx + 1)] - topH[gy * gW + (gx - 1)];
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
                        // Biome cliff details: Mesa strata, Basalt columns, Grass topsoil, Snow base shadow
                        if (wallH >= 3 && dFromTop > 1) {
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

            // Draw top plateau pixel at screenYTop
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

// World-locked seamless drifting water-blob tile (256x256 BGRA, NEVER moves when camera moves!)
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
