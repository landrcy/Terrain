#pragma once
#include <cstdint>
#include <cmath>
#include <array>

namespace terrain {

// Bit-for-bit identical mulberry32 PRNG matching js/noise.js
struct Mulberry32 {
    uint32_t a;
    explicit Mulberry32(uint32_t seed) : a(seed) {}

    double next() {
        a = static_cast<uint32_t>(a + 0x6d2b79f5u);
        uint32_t t = (a ^ (a >> 15)) * (1u | a);
        t = (t + ((t ^ (t >> 7)) * (61u | t))) ^ t;
        return static_cast<double>(t ^ (t >> 14)) / 4294967296.0;
    }
};

// Bit-for-bit identical smooth 2D value noise matching js/noise.js
class Noise2D {
public:
    std::array<uint8_t, 512> perm{};
    std::array<float, 256> vals{};

    explicit Noise2D(uint32_t seed = 1337) {
        init(seed);
    }

    void init(uint32_t seed) {
        Mulberry32 rand(seed);
        std::array<uint8_t, 256> p{};
        for (int i = 0; i < 256; ++i) {
            p[i] = static_cast<uint8_t>(i);
            vals[i] = static_cast<float>(rand.next() * 2.0 - 1.0);
        }
        for (int i = 255; i > 0; --i) {
            int j = static_cast<int>(std::floor(rand.next() * (i + 1)));
            std::swap(p[i], p[j]);
        }
        for (int i = 0; i < 512; ++i) {
            perm[i] = p[i & 255];
        }
    }

    inline uint8_t hash(int ix, int iy) const noexcept {
        return perm[(perm[ix & 255] + (iy & 255)) & 255];
    }

    inline float sample(float x, float y) const noexcept {
        int ix = static_cast<int>(std::floor(x));
        int iy = static_cast<int>(std::floor(y));
        float fx = x - static_cast<float>(ix);
        float fy = y - static_cast<float>(iy);

        // Quintic smoothstep for C2 continuity
        float u = fx * fx * fx * (fx * (fx * 6.0f - 15.0f) + 10.0f);
        float v = fy * fy * fy * (fy * (fy * 6.0f - 15.0f) + 10.0f);

        float v00 = vals[hash(ix, iy)];
        float v10 = vals[hash(ix + 1, iy)];
        float v01 = vals[hash(ix, iy + 1)];
        float v11 = vals[hash(ix + 1, iy + 1)];

        float nx0 = v00 + (v10 - v00) * u;
        float nx1 = v01 + (v11 - v01) * u;
        return nx0 + (nx1 - nx0) * v;
    }
};

inline float clampf(float v, float lo, float hi) noexcept {
    return v < lo ? lo : (v > hi ? hi : v);
}

inline float smoothstep(float edge0, float edge1, float x) noexcept {
    float t = clampf((x - edge0) / (edge1 - edge0), 0.0f, 1.0f);
    return t * t * (3.0f - 2.0f * t);
}

} // namespace terrain
