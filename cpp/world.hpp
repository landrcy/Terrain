#pragma once
#include <cstdint>
#include <cmath>
#include <array>
#include <vector>
#include <string>
#include <unordered_map>
#include <shared_mutex>
#include <algorithm>
#include "noise.hpp"
#include "voronoi.hpp"

namespace terrain {

constexpr int TILE_WORLD = 384;
constexpr int EDIT_RES   = 24;
constexpr float EDIT_CELL = static_cast<float>(TILE_WORLD) / static_cast<float>(EDIT_RES);
constexpr float SUN_X = -0.72f;
constexpr float SUN_Y = -0.69f;

enum class TexKind : uint8_t { Ground, Stone, Basalt, Snow };
enum class PaintTool : uint8_t { Pan, HeatUp, HeatDown, MoistUp, MoistDown, Raise, Lower };

struct RGB {
    float r, g, b;
};

inline RGB lerpRGB(const RGB& a, const RGB& b, float t) noexcept {
    return { a.r + (b.r - a.r) * t, a.g + (b.g - a.g) * t, a.b + (b.b - a.b) * t };
}

inline uint32_t packBGRA(float r, float g, float b, uint8_t a = 255) noexcept {
    uint32_t cr = static_cast<uint32_t>(clampf(r, 0.0f, 255.0f));
    uint32_t cg = static_cast<uint32_t>(clampf(g, 0.0f, 255.0f));
    uint32_t cb = static_cast<uint32_t>(clampf(b, 0.0f, 255.0f));
    return (static_cast<uint32_t>(a) << 24) | (cr << 16) | (cg << 8) | cb;
}

struct TierDef {
    int level;
    const char* name;
    TexKind tex;
    float thresh;
    float h;
    float snap;
    float spike;
    float shade;
    RGB wall;
    RGB lip;
    RGB out;
    float tintR, tintG, tintB, tintA;
};

// Exact 1:1 tier table matching js/dirt-world.js (-7 Mesa Canyon -> +6 Snow)
inline constexpr std::array<TierDef, 24> TIERS = {{
    { -7, "Mesa Canyon",  TexKind::Ground, -1.24f, 14.0f, 0.00f, 0.000f, -0.34f, {110, 46, 26},  {148, 67, 41},  {54, 20, 9},   38, 12, 6, 0.24f },
    { -6, "Mesa Canyon",  TexKind::Ground, -1.10f, 13.0f, 0.00f, 0.000f, -0.26f, {128, 56, 32},  {168, 79, 50},  {63, 24, 11},  46, 16, 8, 0.18f },
    { -5, "Mesa Canyon",  TexKind::Ground, -0.96f, 12.0f, 0.00f, 0.000f, -0.19f, {146, 66, 39},  {186, 92, 59},  {72, 28, 14},  54, 20, 10, 0.12f },
    { -4, "Mesa Canyon",  TexKind::Ground, -0.82f, 11.0f, 0.00f, 0.000f, -0.12f, {163, 77, 46},  {204, 106, 70}, {82, 33, 17},  64, 24, 12, 0.07f },

    { -3, "Desert",       TexKind::Ground, -0.66f, 2.5f,  0.00f, 0.000f, -0.06f, {184, 127, 90}, {212, 157, 118},{94, 60, 37},  255, 240, 224, 0.02f },
    { -2, "Desert",       TexKind::Ground, -0.54f, 2.5f,  0.00f, 0.000f, -0.02f, {176, 121, 85}, {206, 151, 112},{88, 56, 34},  255, 244, 228, 0.03f },

    { -1, "Ground",       TexKind::Ground, -0.44f, 7.0f,  0.00f, 0.000f,  0.03f, {110, 124, 68}, {143, 161, 92}, {54, 64, 32},  255, 248, 232, 0.03f },
    { -1, "Ground",       TexKind::Ground, -0.32f, 6.0f,  0.00f, 0.000f,  0.07f, {102, 117, 62}, {136, 154, 86}, {50, 60, 29},  255, 250, 236, 0.05f },

    {  0, "Ground",       TexKind::Ground, -0.20f, 8.0f,  0.00f, 0.000f,  0.00f, {86, 109, 52},  {117, 145, 74}, {43, 56, 24},  255, 255, 245, 0.02f },
    {  0, "Ground",       TexKind::Ground, -0.08f, 7.0f,  0.00f, 0.000f,  0.05f, {78, 101, 47},  {110, 138, 68}, {38, 51, 21},  255, 255, 245, 0.05f },

    {  1, "Ground",       TexKind::Ground,  0.04f, 8.0f,  0.00f, 0.000f, -0.05f, {63, 87, 38},   {90, 120, 56},  {30, 44, 17},  12, 26, 10, 0.03f },
    {  1, "Ground",       TexKind::Ground,  0.15f, 7.0f,  0.00f, 0.000f,  0.01f, {56, 78, 33},   {84, 112, 52},  {26, 39, 14},  255, 255, 240, 0.04f },

    {  2, "Low Mountain", TexKind::Stone,   0.26f, 15.0f, 0.22f, 0.000f,  0.00f, {86, 85, 83},   {110, 109, 107},{44, 43, 42},  255, 255, 255, 0.01f },
    {  2, "Low Mountain", TexKind::Stone,   0.36f, 13.0f, 0.28f, 0.000f,  0.00f, {76, 75, 73},   {118, 117, 115},{38, 37, 36},  255, 255, 255, 0.07f },

    {  3, "Mountain",     TexKind::Stone,   0.46f, 17.0f, 0.42f, 0.000f,  0.00f, {58, 59, 64},   {78, 80, 87},   {26, 27, 32},  16, 18, 24, 0.25f },
    {  3, "Mountain",     TexKind::Stone,   0.56f, 14.0f, 0.50f, 0.000f,  0.00f, {49, 50, 55},   {71, 73, 81},   {22, 23, 28},  14, 16, 22, 0.32f },

    {  4, "Basalt",       TexKind::Basalt,  0.66f, 19.0f, 0.65f, 0.010f,  0.00f, {34, 36, 44},   {52, 55, 67},   {13, 14, 18},  10, 12, 18, 0.06f },
    {  4, "Basalt",       TexKind::Basalt,  0.75f, 16.0f, 0.72f, 0.014f,  0.00f, {27, 29, 37},   {47, 50, 63},   {10, 11, 15},  255, 255, 255, 0.05f },

    {  5, "Spiky Basalt", TexKind::Basalt,  0.84f, 22.0f, 0.82f, 0.020f,  0.00f, {24, 26, 33},   {42, 45, 57},   {8, 9, 12},    6, 8, 14, 0.14f },
    {  5, "Spiky Basalt", TexKind::Basalt,  0.93f, 18.0f, 0.88f, 0.024f,  0.00f, {18, 20, 26},   {36, 39, 50},   {6, 7, 10},    255, 255, 255, 0.06f },

    {  6, "Snow",         TexKind::Snow,    1.04f, 12.0f, 0.00f, 0.000f,  0.00f, {154, 184, 210},{204, 226, 244},{79, 113, 139},202, 226, 244, 0.16f },
    {  6, "Snow",         TexKind::Snow,    1.15f, 11.0f, 0.00f, 0.000f,  0.00f, {173, 201, 223},{223, 239, 251},{90, 126, 152},226, 242, 254, 0.18f },
    {  6, "Snow",         TexKind::Snow,    1.26f, 10.0f, 0.00f, 0.000f,  0.00f, {192, 216, 235},{238, 247, 253},{101, 138, 164},244, 250, 255, 0.22f },
    {  6, "Snow",         TexKind::Snow,    1.37f,  9.0f, 0.00f, 0.000f,  0.00f, {212, 230, 245},{248, 252, 255},{113, 150, 176},255, 255, 255, 0.28f },
}};

struct WorldConfig {
    float heightScale    = 1.0f;
    float viewAngle      = 60.0f;
    float outlineWidth   = 1.7f;
    float heatOffset     = 0.0f;
    float moistOffset    = 0.0f;
    float biomeSize      = 1.0f;
    float mesaSize       = 1.0f;
    float altCooling     = 1.0f;
    float mountainScale  = 1.0f;
    float canyonDepth    = 1.0f;
    float canyonWidth    = 1.0f;
    float riverWidth     = 1.0f;
    float oceanLevel     = 0.0f;
    float brushStrength  = 1.0f;
};

struct EditChunk {
    std::array<float, EDIT_RES * EDIT_RES> h{};
    std::array<float, EDIT_RES * EDIT_RES> heat{};
    std::array<float, EDIT_RES * EDIT_RES> moist{};
};

inline int64_t chunkKey(int cx, int cy) noexcept {
    return (static_cast<int64_t>(cx) << 32) | static_cast<uint32_t>(cy);
}

struct ElevInfo {
    int level;
    const char* name;
    float heat;
    float moist;
    bool isWater;
};

class World {
public:
    uint32_t seed = 1337;
    WorldConfig cfg{};

    Noise2D noise, warpNoise, biomeNoise, rockNoise, texNoise, heatNoise, moistureNoise, riverNoise, canyonNoise;
    VoronoiTile stoneTile, basaltTile;

    mutable std::shared_mutex editMutex;
    std::unordered_map<int64_t, EditChunk> editChunks;

    World() {
        stoneTile.generate(false);
        basaltTile.generate(true);
        initSeed(1337u);
    }

    void initSeed(uint32_t s) {
        seed = s;
        noise.init(s);
        warpNoise.init(s + 4219u);
        biomeNoise.init(s + 8837u);
        rockNoise.init(s + 19231u);
        texNoise.init(s + 13579u);
        heatNoise.init(s + 27409u);
        moistureNoise.init(s + 35713u);
        riverNoise.init(s + 49157u);
        canyonNoise.init(s + 61231u);
        std::unique_lock lock(editMutex);
        editChunks.clear();
    }

    void clearEdits() {
        std::unique_lock lock(editMutex);
        editChunks.clear();
    }

    float getEditGridValUnlocked(int ix, int iy, int prop) const noexcept {
        int cx = static_cast<int>(std::floor(static_cast<float>(ix) / EDIT_RES));
        int cy = static_cast<int>(std::floor(static_cast<float>(iy) / EDIT_RES));
        auto it = editChunks.find(chunkKey(cx, cy));
        if (it == editChunks.end()) return 0.0f;
        int lx = ix - cx * EDIT_RES;
        int ly = iy - cy * EDIT_RES;
        int idx = ly * EDIT_RES + lx;
        if (prop == 0) return it->second.h[idx];
        if (prop == 1) return it->second.heat[idx];
        return it->second.moist[idx];
    }

    float sampleEditDelta(float wx, float wy, int prop) const noexcept {
        std::shared_lock lock(editMutex);
        if (editChunks.empty()) return 0.0f;
        float gx = wx / EDIT_CELL;
        float gy = wy / EDIT_CELL;
        int x0 = static_cast<int>(std::floor(gx));
        int y0 = static_cast<int>(std::floor(gy));
        float fx = gx - x0;
        float fy = gy - y0;
        float v00 = getEditGridValUnlocked(x0, y0, prop);
        float v10 = getEditGridValUnlocked(x0 + 1, y0, prop);
        float v01 = getEditGridValUnlocked(x0, y0 + 1, prop);
        float v11 = getEditGridValUnlocked(x0 + 1, y0 + 1, prop);
        return (v00 * (1.0f - fx) + v10 * fx) * (1.0f - fy) + (v01 * (1.0f - fx) + v11 * fx) * fy;
    }

    void applyPaintBrush(float worldX, float worldY, float radius, PaintTool tool, float dtScale = 1.0f) {
        if (tool == PaintTool::Pan) return;
        float r2 = radius * radius;
        int ix0 = static_cast<int>(std::floor((worldX - radius) / EDIT_CELL));
        int ix1 = static_cast<int>(std::ceil((worldX + radius) / EDIT_CELL));
        int iy0 = static_cast<int>(std::floor((worldY - radius) / EDIT_CELL));
        int iy1 = static_cast<int>(std::ceil((worldY + radius) / EDIT_CELL));

        int prop = (tool == PaintTool::HeatUp || tool == PaintTool::HeatDown) ? 1
                 : (tool == PaintTool::MoistUp || tool == PaintTool::MoistDown) ? 2 : 0;
        float baseDelta =
            tool == PaintTool::HeatUp ? 0.65f :
            tool == PaintTool::HeatDown ? -0.65f :
            tool == PaintTool::MoistUp ? 0.16f :
            tool == PaintTool::MoistDown ? -0.16f :
            tool == PaintTool::Raise ? 0.10f : -0.10f;
        float delta = baseDelta * dtScale * cfg.brushStrength;
        float minC = prop == 1 ? -10.0f : prop == 2 ? -1.2f : -1.8f;
        float maxC = -minC;

        std::unique_lock lock(editMutex);
        for (int iy = iy0; iy <= iy1; ++iy) {
            float py = iy * EDIT_CELL;
            float dy = py - worldY;
            float dy2 = dy * dy;
            if (dy2 >= r2) continue;
            int cy = static_cast<int>(std::floor(static_cast<float>(iy) / EDIT_RES));
            int ly = iy - cy * EDIT_RES;
            for (int ix = ix0; ix <= ix1; ++ix) {
                float px = ix * EDIT_CELL;
                float dx = px - worldX;
                float d2 = dx * dx + dy2;
                if (d2 >= r2) continue;
                float fall = 1.0f - d2 / r2;
                float w = fall * fall;
                int cx = static_cast<int>(std::floor(static_cast<float>(ix) / EDIT_RES));
                int lx = ix - cx * EDIT_RES;
                EditChunk& ec = editChunks[chunkKey(cx, cy)];
                int idx = ly * EDIT_RES + lx;
                float& target = prop == 0 ? ec.h[idx] : (prop == 1 ? ec.heat[idx] : ec.moist[idx]);
                target = clampf(target + delta * w, minC, maxC);
            }
        }
    }

    float sampleHeat(float wx, float wy) const noexcept {
        float bInv = 1.0f / std::max(0.3f, cfg.biomeSize);
        float wxp = wx + warpNoise.sample(wx * 0.00045f * bInv + 61.3f, wy * 0.00045f * bInv - 27.4f) * 340.0f * cfg.biomeSize;
        float wyp = wy + warpNoise.sample(wx * 0.00045f * bInv - 19.8f, wy * 0.00045f * bInv + 83.2f) * 340.0f * cfg.biomeSize;
        float broad = heatNoise.sample(wxp * 0.00020f * bInv, wyp * 0.00020f * bInv);
        float detail = heatNoise.sample(wxp * 0.00062f * bInv + 11.7f, wyp * 0.00062f * bInv - 44.1f) * 0.20f;
        float raw = (broad + detail) * 6.8f + cfg.heatOffset;
        float mesaPull = 0.62f * cfg.mesaSize;
        float distFromMesa = raw - 2.0f;
        if (mesaPull > 0.01f && std::fabs(distFromMesa) < 1.35f) {
            float pull = 1.0f - std::fabs(distFromMesa) / 1.35f;
            raw -= distFromMesa * pull * pull * std::min(0.92f, mesaPull);
        }
        raw += sampleEditDelta(wx, wy, 1);
        return clampf(raw, -5.0f, 5.0f);
    }

    float sampleMoisture(float wx, float wy) const noexcept {
        float bInv = 1.0f / std::max(0.3f, cfg.biomeSize);
        float wxp = wx + warpNoise.sample(wx * 0.0005f * bInv - 37.2f, wy * 0.0005f * bInv + 52.8f) * 280.0f;
        float wyp = wy + warpNoise.sample(wx * 0.0005f * bInv + 74.1f, wy * 0.0005f * bInv - 18.6f) * 280.0f;
        float broad = moistureNoise.sample(wxp * 0.00027f * bInv, wyp * 0.00027f * bInv);
        float detail = moistureNoise.sample(wxp * 0.0008f * bInv + 23.4f, wyp * 0.0008f * bInv + 19.2f) * 0.24f;
        float raw = 0.5f + (broad + detail) * 0.68f + cfg.moistOffset + sampleEditDelta(wx, wy, 2);
        return clampf(raw, 0.0f, 1.0f);
    }

    float getEffectiveHeat(float baseHeat, float elevVal) const noexcept {
        float altCool = std::max(0.0f, elevVal - 0.22f) * 1.45f * cfg.altCooling;
        return clampf(baseHeat - altCool, -5.0f, 5.0f);
    }

    float getWaterLevel(float heat, float moist) const noexcept {
        float tDesert = smoothstep(2.2f, 3.1f, heat);
        float tMesa = smoothstep(1.3f, 1.85f, heat) * (1.0f - tDesert);
        return -0.50f + cfg.oceanLevel + (moist - 0.5f) * 0.16f - tDesert * 0.26f - tMesa * 0.82f;
    }

    float sampleOceanField(float wx, float wy) const noexcept {
        float ox = wx + warpNoise.sample(wx * 0.00035f - 41.2f, wy * 0.00035f + 29.7f) * 320.0f;
        float oy = wy + warpNoise.sample(wx * 0.00035f + 63.8f, wy * 0.00035f - 52.1f) * 320.0f;
        return biomeNoise.sample(ox * 0.00021f + 91.4f, oy * 0.00021f - 54.8f);
    }

    struct RiverSample { float depth; float bank; };

    RiverSample sampleRiver(float wx, float wy, float baseH) const noexcept {
        if (baseH > 0.50f || cfg.riverWidth <= 0.01f) return { 0.0f, 0.0f };
        float oceanVal = sampleOceanField(wx, wy);
        float coastBoost = smoothstep(0.12f, -0.24f, oceanVal);

        float rx = wx + warpNoise.sample(wx * 0.00072f + 41.2f, wy * 0.00072f - 19.6f) * 250.0f;
        float ry = wy + warpNoise.sample(wx * 0.00072f - 53.8f, wy * 0.00072f + 67.4f) * 250.0f;

        float dist1 = std::fabs(riverNoise.sample(rx * 0.00046f, ry * 0.00046f));
        float dist2 = std::fabs(riverNoise.sample(rx * 0.00078f + 37.5f, ry * 0.00078f - 61.2f));

        float elevFade = baseH > 0.25f ? std::max(0.0f, 1.0f - (baseH - 0.25f) / 0.25f) : 1.0f;
        float rwMult = cfg.riverWidth;
        float chanW1 = (0.034f + std::max(0.0f, 0.22f - baseH) * 0.026f + coastBoost * 0.028f) * elevFade * rwMult;
        float chanW2 = (0.020f + coastBoost * 0.024f) * elevFade * smoothstep(-0.08f, 0.35f, coastBoost + 0.12f) * rwMult;

        float d1 = (chanW1 > 0.004f && dist1 < chanW1) ? 1.0f - (dist1 / chanW1) : 0.0f;
        float b1 = (chanW1 > 0.004f && dist1 < chanW1 * 4.2f) ? std::max(0.0f, 1.0f - dist1 / (chanW1 * 4.2f)) : 0.0f;
        float d2 = (chanW2 > 0.004f && dist2 < chanW2) ? 1.0f - (dist2 / chanW2) : 0.0f;
        float b2 = (chanW2 > 0.004f && dist2 < chanW2 * 3.8f) ? std::max(0.0f, 1.0f - dist2 / (chanW2 * 3.8f)) : 0.0f;
        return { std::max(d1, d2), std::max(b1, b2) };
    }

    float sampleMesaCanyon(float wx, float wy, float heat) const noexcept {
        float tMesaCore = smoothstep(1.36f, 1.76f, heat) * (1.0f - smoothstep(2.24f, 2.64f, heat));
        if (tMesaCore <= 0.01f) return 0.0f;

        float hN = sampleHeat(wx, wy - 190.0f);
        float hS = sampleHeat(wx, wy + 190.0f);
        float hE = sampleHeat(wx + 190.0f, wy);
        float hW = sampleHeat(wx - 190.0f, wy);
        float minH = std::min({ hN, hS, hE, hW });
        float maxH = std::max({ hN, hS, hE, hW });
        float largeMask = smoothstep(1.18f, 1.54f, minH) * (1.0f - smoothstep(2.46f, 2.82f, maxH));
        float mask = tMesaCore * largeMask;
        if (mask <= 0.02f) return 0.0f;

        float cx = wx + warpNoise.sample(wx * 0.00062f - 22.4f, wy * 0.00062f + 58.1f) * 280.0f;
        float cy = wy + warpNoise.sample(wx * 0.00062f + 71.3f, wy * 0.00062f - 34.7f) * 280.0f;

        float widthVar = smoothstep(-0.30f, 0.45f, canyonNoise.sample(wx * 0.00028f + 14.2f, wy * 0.00028f - 27.8f));
        float cwMult = cfg.canyonWidth;
        float mainWidth = (0.22f + widthVar * 0.28f) * cwMult;

        float dMain = std::fabs(canyonNoise.sample(cx * 0.00042f, cy * 0.00042f));
        float mainGorge = smoothstep(mainWidth, 0.0f, dMain);

        float dBranch = std::fabs(canyonNoise.sample(cx * 0.00115f + 48.2f, cy * 0.00115f - 29.5f));
        float branchMask = smoothstep(mainWidth + 0.20f, 0.02f, dMain);
        float sideInlet = smoothstep((0.16f + widthVar * 0.08f) * cwMult, 0.0f, dBranch) * branchMask * 0.88f;
        return std::max(mainGorge, sideInlet) * mask;
    }

    float sampleDirtHeight(float wx, float wy, float heat) const noexcept {
        float warpX = warpNoise.sample(wx * 0.00105f + 13.4f, wy * 0.00105f - 7.9f) * 190.0f;
        float warpY = warpNoise.sample(wx * 0.00105f - 29.1f, wy * 0.00105f + 41.6f) * 190.0f;
        float px = wx + warpX;
        float py = wy + warpY;

        float continent = biomeNoise.sample(wx * 0.00042f - 5.2f, wy * 0.00042f + 19.7f);
        float mountainMask = std::max(0.0f, continent + 0.26f);
        float n1 = noise.sample(px * 0.00105f, py * 0.00105f) * 0.64f;
        float n2 = noise.sample(px * 0.0028f + 43.7f, py * 0.0028f - 29.1f) * 0.28f;
        float n3 = noise.sample(px * 0.0066f - 17.3f, py * 0.0066f + 51.9f) * 0.10f;
        float mtnScale = cfg.mountainScale;
        float ridge = (1.0f - std::fabs(noise.sample(px * 0.0015f + 88.2f, py * 0.0015f - 64.5f))) * 0.72f * mountainMask * mtnScale;

        float h = continent * 0.44f + (n1 + n2 + n3) * (0.55f + 0.45f * mtnScale) + ridge;

        // Desert sweeping dunes
        float tDesert = smoothstep(2.2f, 3.1f, heat);
        if (tDesert > 0.001f) {
            float duneWave = noise.sample(px * 0.00055f + py * 0.00145f, py * 0.00045f - px * 0.00095f);
            float duneCrest = (1.0f - std::fabs(duneWave)) * 0.34f - 0.17f;
            float desertH = continent * 0.38f + n1 * 0.55f + duneCrest - 0.14f + ridge * 0.72f;
            h += (desertH - h) * tDesert;
        }

        // Mesa elevated plateaus + deep layered Grand Canyons
        float tMesa = smoothstep(1.25f, 1.85f, heat) * (1.0f - smoothstep(2.25f, 2.85f, heat));
        if (tMesa > 0.001f && h < 0.28f) {
            float lifted = h + 0.18f * tMesa;
            float s = lifted * 5.2f;
            float fl = std::floor(s);
            float terraced = (fl + smoothstep(0.18f, 0.82f, s - fl)) / 5.2f;
            h += (terraced - h) * (tMesa * 0.78f);

            float canyon = cfg.canyonDepth > 0.01f ? sampleMesaCanyon(wx, wy, heat) : 0.0f;
            if (canyon > 0.005f) {
                float cs = canyon * 6.5f;
                float cfl = std::floor(cs);
                float stepped = (cfl + smoothstep(0.14f, 0.86f, cs - cfl)) / 6.5f;
                h -= stepped * 1.68f * cfg.canyonDepth;
            }
        }

        // Tundra towering alpine mountains
        float tTundra = smoothstep(-2.8f, -3.7f, heat);
        if (tTundra > 0.001f) {
            float alpineRidge = (1.0f - std::fabs(noise.sample(px * 0.00165f - 37.4f, py * 0.00165f + 52.1f))) * 0.56f;
            float alpinePeaks = std::max(0.0f, noise.sample(px * 0.0012f + 18.2f, py * 0.0012f - 24.6f) + 0.25f) * 0.42f;
            h += (alpineRidge + alpinePeaks) * tTundra;
        }

        // Broad Sweeping Oceans
        float oceanVal = sampleOceanField(wx, wy);
        if (oceanVal < -0.14f) {
            h -= smoothstep(-0.14f, -0.44f, oceanVal) * 1.38f;
        }

        // Shallow 3D carved rivers
        if (h < 0.24f) {
            RiverSample rv = sampleRiver(wx, wy, h);
            if (rv.bank > 0.0f) {
                h -= rv.bank * rv.bank * 0.10f;
                if (rv.depth > 0.0f) {
                    float localWater = -0.50f + cfg.oceanLevel - tDesert * 0.26f;
                    float riverBed = localWater - 0.06f;
                    float trench = smoothstep(0.0f, 0.75f, rv.depth);
                    if (riverBed < h) h += (riverBed - h) * trench;
                }
            }
        }

        h += sampleEditDelta(wx, wy, 0);
        return h;
    }

    const char* getGroundBiomeName(float heat, float moist) const noexcept {
        if (heat >= 2.5f) return "Desert";
        if (heat >= 1.5f) return "Mesa";
        if (heat >= -1.5f) return moist < 0.30f ? "Dry Grass" : moist > 0.72f ? "Lush Grass" : "Grass";
        if (heat <= -3.1f) return "Tundra";
        return "Dark Forest";
    }

    ElevInfo getElevationInfo(float wx, float wy) const noexcept {
        float heat = sampleHeat(wx, wy);
        float moist = sampleMoisture(wx, wy);
        float v = sampleDirtHeight(wx, wy, heat);
        float effHeat = getEffectiveHeat(heat, v);
        float waterLvl = getWaterLevel(heat, moist);
        if (v < waterLvl) {
            float ov = sampleOceanField(wx, wy);
            RiverSample rv = sampleRiver(wx, wy, 0.0f);
            const char* wName = ov < -0.26f ? "Ocean" : rv.depth > 0.15f ? "River" : "Lake";
            return { -4, wName, effHeat, moist, true };
        }
        int level = -4;
        const char* name = getGroundBiomeName(heat, moist);
        bool inCanyon = sampleMesaCanyon(wx, wy, heat) > 0.28f;
        if (inCanyon) name = "Mesa Canyon";
        for (const auto& tier : TIERS) {
            if (tier.level == 6 && effHeat > -3.0f) continue;
            if (v >= tier.thresh) {
                level = tier.level;
                name = (tier.tex == TexKind::Ground) ? (inCanyon ? "Mesa Canyon" : getGroundBiomeName(heat, moist)) : tier.name;
            }
        }
        return { level, name, effHeat, moist, false };
    }

    // Fast spiral landmark finder for Tundra / Canyon / Ocean preset spawns
    void findPresetLocation(int mode, float& outX, float& outY) const {
        float bestX = 0.0f, bestY = 0.0f, bestScore = -1e9f;
        const float step = 180.0f;
        for (int ring = 0; ring <= 24; ++ring) {
            int count = std::max(1, ring * 8);
            for (int i = 0; i < count; ++i) {
                float ang = (static_cast<float>(i) / count) * 6.2831853f;
                float wx = std::cos(ang) * ring * step;
                float wy = std::sin(ang) * ring * step;
                float heat = sampleHeat(wx, wy);
                if (mode == 0) { // Tundra
                    if (heat > -3.4f) continue;
                    float h = sampleDirtHeight(wx, wy, heat);
                    float score = (-heat - 3.0f) * 2.0f + (h > 0.55f && h < 1.25f ? 4.0f : h > 0.2f ? 2.0f : 0.0f);
                    if (score > bestScore) { bestScore = score; bestX = wx; bestY = wy; }
                    if (bestScore >= 5.5f) break;
                } else if (mode == 1) { // Canyon
                    float canyon = sampleMesaCanyon(wx, wy, heat);
                    if (canyon <= 0.25f) continue;
                    float score = canyon * 10.0f;
                    if (score > bestScore) { bestScore = score; bestX = wx; bestY = wy; }
                    if (bestScore >= 7.2f) break;
                } else { // Ocean
                    float ov = sampleOceanField(wx, wy);
                    if (ov > -0.16f || ov < -0.34f) continue;
                    RiverSample rv = sampleRiver(wx, wy, 0.0f);
                    float score = 3.0f - std::fabs(ov + 0.24f) * 12.0f + rv.depth * 5.0f;
                    if (score > bestScore) { bestScore = score; bestX = wx; bestY = wy; }
                    if (bestScore >= 6.0f) break;
                }
            }
            if ((mode == 0 && bestScore >= 5.5f) ||
                (mode == 1 && bestScore >= 7.2f) ||
                (mode == 2 && bestScore >= 6.0f)) break;
        }
        outX = bestX;
        outY = bestY;
    }
};

} // namespace terrain
