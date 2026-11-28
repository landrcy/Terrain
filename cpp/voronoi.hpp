#pragma once
#include <cstdint>
#include <cmath>
#include <vector>
#include "noise.hpp"

namespace terrain {

// Seamless 256x256 tileable Voronoi stone & basalt texture + O(1) cell-center offset lookup
struct VoronoiTile {
    static constexpr int SIZE = 256;
    std::vector<uint32_t> pixels;  // BGRA 32-bit
    std::vector<int16_t> offsets;  // [dx, dy] to nearest cell center (2 * SIZE * SIZE)

    void generate(bool isBasalt) {
        pixels.resize(SIZE * SIZE);
        offsets.resize(SIZE * SIZE * 2);

        const int gridN = isBasalt ? 11 : 10;
        const float cellSz = static_cast<float>(SIZE) / static_cast<float>(gridN);
        Mulberry32 rng(isBasalt ? 91827u : 44123u);

        struct Site { float x, y, shade; };
        std::vector<Site> sites(gridN * gridN);
        for (int gy = 0; gy < gridN; ++gy) {
            for (int gx = 0; gx < gridN; ++gx) {
                float sx = (gx + 0.14f + static_cast<float>(rng.next()) * 0.72f) * cellSz;
                float sy = (gy + 0.14f + static_cast<float>(rng.next()) * 0.72f) * cellSz;
                float sh = static_cast<float>(rng.next()) * 2.0f - 1.0f;
                sites[gy * gridN + gx] = { sx, sy, sh };
            }
        }

        Noise2D grain(isBasalt ? 7711u : 5511u);

        for (int py = 0; py < SIZE; ++py) {
            int cy = static_cast<int>(py / cellSz) % gridN;
            for (int px = 0; px < SIZE; ++px) {
                int cx = static_cast<int>(px / cellSz) % gridN;
                float d1 = 1e9f, d2 = 1e9f;
                float bestDx = 0.0f, bestDy = 0.0f, bestShade = 0.0f;

                for (int oy = -1; oy <= 1; ++oy) {
                    int ny = (cy + oy + gridN) % gridN;
                    for (int ox = -1; ox <= 1; ++ox) {
                        int nx = (cx + ox + gridN) % gridN;
                        const Site& s = sites[ny * gridN + nx];
                        float dx = s.x - static_cast<float>(px);
                        float dy = s.y - static_cast<float>(py);
                        if (dx > SIZE * 0.5f) dx -= SIZE;
                        if (dx < -SIZE * 0.5f) dx += SIZE;
                        if (dy > SIZE * 0.5f) dy -= SIZE;
                        if (dy < -SIZE * 0.5f) dy += SIZE;
                        float d = std::sqrt(dx * dx + dy * dy);
                        if (d < d1) {
                            d2 = d1;
                            d1 = d;
                            bestDx = dx;
                            bestDy = dy;
                            bestShade = s.shade;
                        } else if (d < d2) {
                            d2 = d;
                        }
                    }
                }

                int idx = py * SIZE + px;
                offsets[idx * 2]     = static_cast<int16_t>(std::lround(bestDx));
                offsets[idx * 2 + 1] = static_cast<int16_t>(std::lround(bestDy));

                float edge = d2 - d1;
                float gVal = grain.sample(px * 0.14f, py * 0.14f) * 9.0f;
                // Subtle top-left bevel inside each polygon cell
                float bevel = clampf((-bestDx - bestDy) * 0.045f, -1.0f, 1.0f) * 10.0f;

                float r, g, b;
                if (isBasalt) {
                    r = 56.0f + bestShade * 12.0f + bevel * 0.7f + gVal * 0.6f;
                    g = 59.0f + bestShade * 12.0f + bevel * 0.7f + gVal * 0.6f;
                    b = 68.0f + bestShade * 14.0f + bevel * 0.8f + gVal * 0.7f;
                    if (edge < 1.65f) {
                        float t = 1.0f - edge / 1.65f;
                        r *= (1.0f - t * 0.62f);
                        g *= (1.0f - t * 0.62f);
                        b *= (1.0f - t * 0.58f);
                    }
                } else {
                    r = 128.0f + bestShade * 14.0f + bevel + gVal * 0.8f;
                    g = 126.0f + bestShade * 14.0f + bevel + gVal * 0.8f;
                    b = 123.0f + bestShade * 13.0f + bevel + gVal * 0.8f;
                    if (edge < 1.45f) {
                        float t = 1.0f - edge / 1.45f;
                        r *= (1.0f - t * 0.42f);
                        g *= (1.0f - t * 0.42f);
                        b *= (1.0f - t * 0.42f);
                    }
                }

                uint8_t cr = static_cast<uint8_t>(clampf(r, 0.0f, 255.0f));
                uint8_t cg = static_cast<uint8_t>(clampf(g, 0.0f, 255.0f));
                uint8_t cb = static_cast<uint8_t>(clampf(b, 0.0f, 255.0f));
                pixels[idx] = (255u << 24) | (static_cast<uint32_t>(cr) << 16)
                            | (static_cast<uint32_t>(cg) << 8) | cb;
            }
        }
    }

    inline uint32_t samplePixel(int wx, int wy) const noexcept {
        int tx = ((wx % SIZE) + SIZE) % SIZE;
        int ty = ((wy % SIZE) + SIZE) % SIZE;
        return pixels[ty * SIZE + tx];
    }

    inline void getCellCenter(float wx, float wy, float& outCx, float& outCy) const noexcept {
        int tx = ((static_cast<int>(wx) % SIZE) + SIZE) % SIZE;
        int ty = ((static_cast<int>(wy) % SIZE) + SIZE) % SIZE;
        int idx = (ty * SIZE + tx) * 2;
        outCx = wx + static_cast<float>(offsets[idx]);
        outCy = wy + static_cast<float>(offsets[idx + 1]);
    }
};

} // namespace terrain
