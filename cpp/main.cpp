#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <windowsx.h>
#include <cstdint>
#include <cmath>
#include <cstdio>
#include <string>
#include <vector>
#include <deque>
#include <unordered_map>
#include <unordered_set>
#include <memory>
#include <thread>
#include <mutex>
#include <condition_variable>
#include <atomic>
#include <chrono>
#include <algorithm>

#include "world.hpp"
#include "renderer.hpp"

using namespace terrain;

namespace {

struct ChunkJob {
    int cx, cy;
    int lod; // 1 = detail (384u), 4 = regional (1536u), 16 = planet (6144u)
    uint32_t gen;
};

struct CompletedChunk {
    int cx, cy;
    int lod;
    uint32_t gen;
    std::shared_ptr<BakedChunk> data;
};

inline uint64_t lodChunkKey(int lod, int cx, int cy) noexcept {
    uint64_t a = static_cast<uint64_t>(static_cast<uint32_t>(cx) & 0xFFFFFFu);
    uint64_t b = static_cast<uint64_t>(static_cast<uint32_t>(cy) & 0xFFFFFFu);
    uint64_t l = static_cast<uint64_t>(lod & 0xFFu);
    return (l << 48) | (a << 24) | b;
}

struct AppState {
    World world;
    WaterBlobTile waterTile;

    double camX = 640.0;
    double camY = 400.0;
    double zoom = 0.80;
    int viewW = 1280;
    int viewH = 800;

    PaintTool tool = PaintTool::Pan;
    float brushRadius = 180.0f;
    bool dragging = false;
    bool painting = false;
    bool showHud = true;
    int lastMouseX = 0, lastMouseY = 0;
    int hoverX = -1, hoverY = -1;
    bool keys[256]{};

    uint64_t frameCount = 0;
    std::atomic<uint32_t> worldGen{1};
    double fps = 60.0;

    std::unordered_map<uint64_t, std::shared_ptr<BakedChunk>> chunkCache;
    std::unordered_set<uint64_t> inFlight;

    // Multi-threaded worker pool for instant chunk baking across all CPU cores!
    std::vector<std::thread> workers;
    std::mutex queueMtx;
    std::condition_variable queueCv;
    std::deque<ChunkJob> jobQueue;
    std::mutex doneMtx;
    std::vector<CompletedChunk> doneQueue;
    std::atomic<bool> running{true};

    // Double-buffered 32-bit DIB backbuffer for zero-flicker Win32 presentation
    std::vector<uint32_t> backbuffer;
    BITMAPINFO bmi{};

    void startWorkers() {
        unsigned nThreads = std::max(4u, std::thread::hardware_concurrency());
        for (unsigned i = 0; i < nThreads; ++i) {
            workers.emplace_back([this]() {
                while (running.load(std::memory_order_relaxed)) {
                    ChunkJob job{};
                    {
                        std::unique_lock lk(queueMtx);
                        queueCv.wait(lk, [this]() { return !jobQueue.empty() || !running.load(); });
                        if (!running.load()) break;
                        job = jobQueue.front();
                        jobQueue.pop_front();
                    }
                    if (job.gen != worldGen.load(std::memory_order_relaxed)) continue;
                    auto baked = bakeChunkCPU(world, job.cx, job.cy, job.lod);
                    {
                        std::lock_guard lk(doneMtx);
                        doneQueue.push_back({ job.cx, job.cy, job.lod, job.gen, std::move(baked) });
                    }
                }
            });
        }
    }

    void stopWorkers() {
        running.store(false);
        queueCv.notify_all();
        for (auto& t : workers) if (t.joinable()) t.join();
        workers.clear();
    }

    void invalidateAllChunks() {
        worldGen.fetch_add(1);
        {
            std::lock_guard lk(queueMtx);
            jobQueue.clear();
        }
        {
            std::lock_guard lk(doneMtx);
            doneQueue.clear();
        }
        chunkCache.clear();
        inFlight.clear();
    }

    void getViewMetrics(float& ySquash) const noexcept {
        float rad = world.cfg.viewAngle * 3.14159265f / 180.0f;
        ySquash = clampf(std::sin(rad) / 0.8660254f, 0.25f, 1.0f);
    }

    void screenToWorld(int sx, int sy, float& wx, float& wy) const noexcept {
        float ySquash;
        getViewMetrics(ySquash);
        double zx = zoom;
        double zy = zoom * ySquash;
        wx = static_cast<float>((sx - camX) / zx);
        wy = static_cast<float>((sy - camY) / zy);
    }

    void centerOnWorld(float wx, float wy) noexcept {
        float ySquash;
        getViewMetrics(ySquash);
        camX = viewW * 0.5 - wx * zoom;
        camY = viewH * 0.5 - wy * zoom * ySquash;
    }

    void paintAtScreen(int sx, int sy, float dtScale) {
        float wx, wy;
        screenToWorld(sx, sy, wx, wy);
        world.applyPaintBrush(wx, wy, brushRadius, tool, dtScale);

        int lod = zoom < 0.055 ? 16 : (zoom < 0.22 ? 4 : 1);
        float span = static_cast<float>(TILE_WORLD * lod);
        float padX = brushRadius + 32.0f;
        float padTop = brushRadius + 220.0f * world.cfg.heightScale;
        float padBot = brushRadius + 32.0f;
        int cx0 = static_cast<int>(std::floor((wx - padX) / span));
        int cx1 = static_cast<int>(std::floor((wx + padX) / span));
        int cy0 = static_cast<int>(std::floor((wy - padTop) / span));
        int cy1 = static_cast<int>(std::floor((wy + padBot) / span));

        uint32_t gen = worldGen.load();
        std::lock_guard lk(queueMtx);
        for (int cy = cy0; cy <= cy1; ++cy) {
            for (int cx = cx0; cx <= cx1; ++cx) {
                uint64_t k = lodChunkKey(lod, cx, cy);
                auto it = chunkCache.find(k);
                if (it != chunkCache.end()) it->second->dirty = true;
                if (inFlight.insert(k).second) {
                    jobQueue.push_front({ cx, cy, lod, gen });
                }
            }
        }
        queueCv.notify_all();
    }

    void jumpPreset(int mode) {
        uint32_t newSeed = static_cast<uint32_t>(
            std::chrono::high_resolution_clock::now().time_since_epoch().count() & 0xFFFFFu);
        world.initSeed(newSeed);
        invalidateAllChunks();
        float tx = 0, ty = 0;
        world.findPresetLocation(mode, tx, ty);
        centerOnWorld(tx, ty);
    }

    void resize(int w, int h) {
        viewW = std::max(1, w);
        viewH = std::max(1, h);
        backbuffer.assign(static_cast<size_t>(viewW) * viewH, packBGRA(140, 133, 120));
        bmi = {};
        bmi.bmiHeader.biSize = sizeof(BITMAPINFOHEADER);
        bmi.bmiHeader.biWidth = viewW;
        bmi.bmiHeader.biHeight = -viewH; // top-down DIB
        bmi.bmiHeader.biPlanes = 1;
        bmi.bmiHeader.biBitCount = 32;
        bmi.bmiHeader.biCompression = BI_RGB;
    }

    void updateAndRender(float dt, float tSec) {
        frameCount++;

        // WASD smooth camera movement
        float moveSpd = (keys[VK_SHIFT] ? 900.0f : 440.0f) * dt;
        if (keys['W'] || keys[VK_UP])    camY += moveSpd;
        if (keys['S'] || keys[VK_DOWN])  camY -= moveSpd;
        if (keys['A'] || keys[VK_LEFT])  camX += moveSpd;
        if (keys['D'] || keys[VK_RIGHT]) camX -= moveSpd;

        // Harvest completed worker chunks
        {
            std::vector<CompletedChunk> ready;
            {
                std::lock_guard lk(doneMtx);
                ready.swap(doneQueue);
            }
            uint32_t curGen = worldGen.load();
            for (auto& c : ready) {
                uint64_t k = lodChunkKey(c.lod, c.cx, c.cy);
                inFlight.erase(k);
                if (c.gen != curGen) continue;
                c.data->lastUsed = frameCount;
                c.data->dirty = false;
                chunkCache[k] = std::move(c.data);
            }
        }

        float ySquash;
        getViewMetrics(ySquash);
        double zx = zoom;
        double zy = zoom * ySquash;

        // Automatic 3-tier LOD (1x detail -> 4x regional -> 16x planet scale!) so you can scroll out forever!
        int lod = zoom < 0.055 ? 16 : (zoom < 0.22 ? 4 : 1);
        double chunkWorld = static_cast<double>(TILE_WORLD * lod);

        double minX = -camX / zx;
        double maxX = (viewW - camX) / zx;
        double minY = -camY / zy;
        double maxY = (viewH - camY) / zy;

        int cx0 = static_cast<int>(std::floor(minX / chunkWorld)) - 1;
        int cx1 = static_cast<int>(std::floor(maxX / chunkWorld)) + 1;
        int cy0 = static_cast<int>(std::floor(minY / chunkWorld)) - 1;
        int cy1 = static_cast<int>(std::floor(maxY / chunkWorld)) + 1;

        uint32_t curGen = worldGen.load();
        bool anyVisibleWater = false;
        std::vector<std::pair<double, ChunkJob>> toEnqueue;
        double midCx = (cx0 + cx1) * 0.5;
        double midCy = (cy0 + cy1) * 0.5;

        for (int cy = cy0; cy <= cy1; ++cy) {
            for (int cx = cx0; cx <= cx1; ++cx) {
                uint64_t k = lodChunkKey(lod, cx, cy);
                auto it = chunkCache.find(k);
                if (it != chunkCache.end()) {
                    it->second->lastUsed = frameCount;
                    if (it->second->hasWater) anyVisibleWater = true;
                } else if (inFlight.find(k) == inFlight.end()) {
                    double d2 = (cx - midCx) * (cx - midCx) + (cy - midCy) * (cy - midCy);
                    toEnqueue.push_back({ d2, { cx, cy, lod, curGen } });
                }
            }
        }

        if (!toEnqueue.empty()) {
            std::sort(toEnqueue.begin(), toEnqueue.end(),
                [](const auto& a, const auto& b) { return a.first < b.first; });
            std::lock_guard lk(queueMtx);
            for (const auto& item : toEnqueue) {
                uint64_t k = lodChunkKey(item.second.lod, item.second.cx, item.second.cy);
                if (inFlight.insert(k).second) {
                    jobQueue.push_back(item.second);
                }
            }
            queueCv.notify_all();
        }

        // Generous 2,400-chunk cache (only ~150MB) so revisiting zoomed areas is instant!
        if (chunkCache.size() > 2400) {
            for (auto it = chunkCache.begin(); it != chunkCache.end(); ) {
                if (it->second->lastUsed + 180 < frameCount) it = chunkCache.erase(it);
                else ++it;
            }
        }

        // Clear backbuffer with neutral earth tone
        uint32_t bg = packBGRA(140, 133, 120);
        std::fill(backbuffer.begin(), backbuffer.end(), bg);

        if (anyVisibleWater) {
            waterTile.update(tSec);
        }

        // Blit visible chunks with world-locked animated drifting water blobs behind water pixels!
        constexpr int CR = BakedChunk::RES;
        constexpr int WS = WaterBlobTile::SIZE;
        const float wScale = static_cast<float>(WS) / WaterBlobTile::WORLD_SPAN;

        for (int cy = cy0; cy <= cy1; ++cy) {
            int sy0 = static_cast<int>(std::floor(camY + cy * chunkWorld * zy));
            int sy1 = static_cast<int>(std::floor(camY + (cy + 1) * chunkWorld * zy));
            int sh = sy1 - sy0;
            if (sh <= 0 || sy1 <= 0 || sy0 >= viewH) continue;

            for (int cx = cx0; cx <= cx1; ++cx) {
                auto it = chunkCache.find(lodChunkKey(lod, cx, cy));
                if (it == chunkCache.end()) continue;
                const BakedChunk& ch = *it->second;

                int sx0 = static_cast<int>(std::floor(camX + cx * chunkWorld * zx));
                int sx1 = static_cast<int>(std::floor(camX + (cx + 1) * chunkWorld * zx));
                int sw = sx1 - sx0;
                if (sw <= 0 || sx1 <= 0 || sx0 >= viewW) continue;

                int xStart = std::max(0, sx0);
                int xEnd   = std::min(viewW, sx1);
                int yStart = std::max(0, sy0);
                int yEnd   = std::min(viewH, sy1);

                float invSw = static_cast<float>(CR) / static_cast<float>(sw);
                float invSh = static_cast<float>(CR) / static_cast<float>(sh);

                for (int sy = yStart; sy < yEnd; ++sy) {
                    int ty = std::min(CR - 1, static_cast<int>((sy - sy0) * invSh));
                    const uint32_t* srcRow = ch.pixels.data() + ty * CR;
                    uint32_t* dstRow = backbuffer.data() + sy * viewW;

                    float worldY = static_cast<float>((sy - camY) / zy);
                    int wty = ((static_cast<int>(std::floor(worldY * wScale)) % WS) + WS) % WS;
                    const uint32_t* waterRow = ch.hasWater ? (waterTile.pixels.data() + wty * WS) : nullptr;

                    for (int sx = xStart; sx < xEnd; ++sx) {
                        int tx = std::min(CR - 1, static_cast<int>((sx - sx0) * invSw));
                        uint32_t p = srcRow[tx];
                        uint32_t a = p >> 24;
                        if (a == 255u) {
                            dstRow[sx] = p;
                        } else if (waterRow) {
                            float worldX = static_cast<float>((sx - camX) / zx);
                            int wtx = ((static_cast<int>(std::floor(worldX * wScale)) % WS) + WS) % WS;
                            uint32_t wp = waterRow[wtx];
                            uint32_t invA = 255u - a;
                            uint32_t rr = (((p >> 16) & 255u) * a + ((wp >> 16) & 255u) * invA) >> 8;
                            uint32_t gg = (((p >> 8)  & 255u) * a + ((wp >> 8)  & 255u) * invA) >> 8;
                            uint32_t bb = ((p & 255u) * a + (wp & 255u) * invA) >> 8;
                            dstRow[sx] = (255u << 24) | (rr << 16) | (gg << 8) | bb;
                        } else {
                            dstRow[sx] = p;
                        }
                    }
                }
            }
        }
    }
};

AppState* g_app = nullptr;

const char* toolName(PaintTool t) {
    switch (t) {
        case PaintTool::Pan:       return "1:Pan";
        case PaintTool::HeatUp:    return "2:Heat+";
        case PaintTool::HeatDown:  return "3:Heat-";
        case PaintTool::MoistUp:   return "4:Moist+";
        case PaintTool::MoistDown: return "5:Moist-";
        case PaintTool::Raise:     return "6:Raise";
        case PaintTool::Lower:     return "7:Lower";
    }
    return "Pan";
}

LRESULT CALLBACK WndProc(HWND hwnd, UINT msg, WPARAM wParam, LPARAM lParam) {
    if (!g_app) return DefWindowProcA(hwnd, msg, wParam, lParam);

    switch (msg) {
    case WM_SIZE:
        g_app->resize(LOWORD(lParam), HIWORD(lParam));
        return 0;

    case WM_LBUTTONDOWN:
        SetCapture(hwnd);
        g_app->lastMouseX = GET_X_LPARAM(lParam);
        g_app->lastMouseY = GET_Y_LPARAM(lParam);
        if (g_app->tool == PaintTool::Pan) {
            g_app->dragging = true;
        } else {
            g_app->painting = true;
            g_app->paintAtScreen(g_app->lastMouseX, g_app->lastMouseY, 1.0f);
        }
        return 0;

    case WM_RBUTTONDOWN:
    case WM_MBUTTONDOWN:
        SetCapture(hwnd);
        g_app->lastMouseX = GET_X_LPARAM(lParam);
        g_app->lastMouseY = GET_Y_LPARAM(lParam);
        g_app->dragging = true;
        return 0;

    case WM_MOUSEMOVE: {
        int mx = GET_X_LPARAM(lParam);
        int my = GET_Y_LPARAM(lParam);
        g_app->hoverX = mx;
        g_app->hoverY = my;
        if (g_app->dragging) {
            g_app->camX += (mx - g_app->lastMouseX);
            g_app->camY += (my - g_app->lastMouseY);
            g_app->lastMouseX = mx;
            g_app->lastMouseY = my;
        } else if (g_app->painting) {
            float d = std::hypot(static_cast<float>(mx - g_app->lastMouseX),
                                 static_cast<float>(my - g_app->lastMouseY));
            if (d >= 10.0f) {
                g_app->paintAtScreen(mx, my, 0.85f);
                g_app->lastMouseX = mx;
                g_app->lastMouseY = my;
            }
        }
        return 0;
    }

    case WM_LBUTTONUP:
    case WM_RBUTTONUP:
    case WM_MBUTTONUP:
        ReleaseCapture();
        g_app->dragging = false;
        g_app->painting = false;
        return 0;

    case WM_MOUSEWHEEL: {
        POINT pt{ GET_X_LPARAM(lParam), GET_Y_LPARAM(lParam) };
        ScreenToClient(hwnd, &pt);
        int delta = GET_WHEEL_DELTA_WPARAM(wParam);
        double factor = delta > 0 ? 1.18 : (1.0 / 1.18);
        double prev = g_app->zoom;
        double next = std::clamp(prev * factor, 0.008, 24.0); // Keep scrolling out to planet scale or way in!
        double ratio = next / prev;
        g_app->camX = pt.x - (pt.x - g_app->camX) * ratio;
        g_app->camY = pt.y - (pt.y - g_app->camY) * ratio;
        g_app->zoom = next;
        return 0;
    }

    case WM_KEYDOWN: {
        if (wParam < 256) g_app->keys[wParam] = true;
        switch (wParam) {
            case '1': g_app->tool = PaintTool::Pan; break;
            case '2': g_app->tool = PaintTool::HeatUp; break;
            case '3': g_app->tool = PaintTool::HeatDown; break;
            case '4': g_app->tool = PaintTool::MoistUp; break;
            case '5': g_app->tool = PaintTool::MoistDown; break;
            case '6': g_app->tool = PaintTool::Raise; break;
            case '7': g_app->tool = PaintTool::Lower; break;
            case 'C': g_app->world.clearEdits(); g_app->invalidateAllChunks(); break;
            case 'R': {
                uint32_t s = static_cast<uint32_t>(
                    std::chrono::high_resolution_clock::now().time_since_epoch().count() & 0xFFFFFu);
                g_app->world.initSeed(s);
                g_app->invalidateAllChunks();
                break;
            }
            case 'T': g_app->jumpPreset(0); break; // Tundra
            case 'G': g_app->jumpPreset(1); break; // Grand Canyon
            case 'O': g_app->jumpPreset(2); break; // Ocean
            case 'H': g_app->showHud = !g_app->showHud; break;
            case VK_OEM_4: g_app->brushRadius = std::max(60.0f, g_app->brushRadius - 20.0f); break; // [
            case VK_OEM_6: g_app->brushRadius = std::min(440.0f, g_app->brushRadius + 20.0f); break; // ]
            case VK_OEM_MINUS:
                g_app->world.cfg.heightScale = std::max(0.2f, g_app->world.cfg.heightScale - 0.15f);
                g_app->invalidateAllChunks();
                break;
            case VK_OEM_PLUS:
                g_app->world.cfg.heightScale = std::min(2.2f, g_app->world.cfg.heightScale + 0.15f);
                g_app->invalidateAllChunks();
                break;
            case VK_ESCAPE:
                PostQuitMessage(0);
                break;
        }
        return 0;
    }

    case WM_KEYUP:
        if (wParam < 256) g_app->keys[wParam] = false;
        return 0;

    case WM_DESTROY:
        PostQuitMessage(0);
        return 0;
    }
    return DefWindowProcA(hwnd, msg, wParam, lParam);
}

void drawHud(HDC hdc, const AppState& app) {
    if (!app.showHud) return;

    float wx, wy;
    app.screenToWorld(app.viewW / 2, app.viewH / 2, wx, wy);
    ElevInfo info = app.world.getElevationInfo(wx, wy);

    char topBuf[256];
    std::snprintf(topBuf, sizeof(topBuf),
        " Infinite Dirt World C++  |  X %d  Y %d  |  %s%d %s  |  Heat %+.1f  Moist %d%%  |  %.0f FPS (%zu chunks)  |  Seed %u ",
        static_cast<int>(wx), static_cast<int>(wy),
        info.level > 0 ? "+" : "", info.level, info.name,
        info.heat, static_cast<int>(info.moist * 100.0f),
        app.fps, app.chunkCache.size(), app.world.seed);

    char botBuf[256];
    std::snprintf(botBuf, sizeof(botBuf),
        " Tool: [%s] (1-7)  Brush: %.0fpx ([/])  Height: %.0f%% (-/+)  |  T:Tundra  G:Canyon  O:Ocean  R:New Seed  C:Clear  Right-Drag:Pan  H:HUD ",
        toolName(app.tool), app.brushRadius, app.world.cfg.heightScale * 100.0f);

    HFONT font = CreateFontA(15, 0, 0, 0, FW_SEMIBOLD, FALSE, FALSE, FALSE,
                             ANSI_CHARSET, OUT_DEFAULT_PRECIS, CLIP_DEFAULT_PRECIS,
                             CLEARTYPE_QUALITY, DEFAULT_PITCH | FF_SWISS, "Segoe UI");
    HFONT oldFont = static_cast<HFONT>(SelectObject(hdc, font));

    SetBkMode(hdc, OPAQUE);
    SetBkColor(hdc, RGB(24, 28, 34));
    SetTextColor(hdc, RGB(240, 245, 250));
    TextOutA(hdc, 12, 12, topBuf, static_cast<int>(std::strlen(topBuf)));
    TextOutA(hdc, 12, app.viewH - 30, botBuf, static_cast<int>(std::strlen(botBuf)));

    // Draw isometric elliptical brush cursor when a paint tool is active
    if (app.tool != PaintTool::Pan && app.hoverX >= 0 && app.hoverY >= 0) {
        float ySquash;
        app.getViewMetrics(ySquash);
        int rx = static_cast<int>(app.brushRadius * app.zoom);
        int ry = static_cast<int>(app.brushRadius * app.zoom * ySquash);
        COLORREF col = RGB(255, 110, 60);
        if (app.tool == PaintTool::HeatDown) col = RGB(75, 195, 245);
        else if (app.tool == PaintTool::MoistUp) col = RGB(45, 135, 255);
        else if (app.tool == PaintTool::MoistDown) col = RGB(215, 165, 90);
        else if (app.tool == PaintTool::Raise) col = RGB(120, 200, 90);
        else if (app.tool == PaintTool::Lower) col = RGB(160, 165, 180);

        HPEN pen = CreatePen(PS_SOLID, 2, col);
        HGDIOBJ oldPen = SelectObject(hdc, pen);
        HGDIOBJ oldBrush = SelectObject(hdc, GetStockObject(NULL_BRUSH));
        Ellipse(hdc, app.hoverX - rx, app.hoverY - ry, app.hoverX + rx, app.hoverY + ry);
        SelectObject(hdc, oldBrush);
        SelectObject(hdc, oldPen);
        DeleteObject(pen);
    }

    SelectObject(hdc, oldFont);
    DeleteObject(font);
}

} // namespace

int WINAPI WinMain(HINSTANCE hInstance, HINSTANCE, LPSTR, int nCmdShow) {
    AppState app;
    g_app = &app;

    WNDCLASSA wc{};
    wc.lpfnWndProc = WndProc;
    wc.hInstance = hInstance;
    wc.lpszClassName = "InfiniteDirtWorldCPP";
    wc.hCursor = LoadCursor(nullptr, IDC_ARROW);
    RegisterClassA(&wc);

    HWND hwnd = CreateWindowExA(
        0, wc.lpszClassName, "Infinite Dirt World — Native C++20",
        WS_OVERLAPPEDWINDOW, CW_USEDEFAULT, CW_USEDEFAULT, 1280, 800,
        nullptr, nullptr, hInstance, nullptr);
    if (!hwnd) return 1;

    RECT rc{};
    GetClientRect(hwnd, &rc);
    app.resize(rc.right - rc.left, rc.bottom - rc.top);
    app.camX = app.viewW * 0.5;
    app.camY = app.viewH * 0.5;
    app.startWorkers();

    ShowWindow(hwnd, nCmdShow);
    UpdateWindow(hwnd);

    using Clock = std::chrono::high_resolution_clock;
    auto tStart = Clock::now();
    auto tPrev = tStart;
    double fpsAccum = 0.0;
    int fpsFrames = 0;

    MSG msg{};
    bool alive = true;
    while (alive) {
        while (PeekMessageA(&msg, nullptr, 0, 0, PM_REMOVE)) {
            if (msg.message == WM_QUIT) { alive = false; break; }
            TranslateMessage(&msg);
            DispatchMessageA(&msg);
        }
        if (!alive) break;

        auto tNow = Clock::now();
        float dt = std::clamp(std::chrono::duration<float>(tNow - tPrev).count(), 0.001f, 0.05f);
        float tSec = std::chrono::duration<float>(tNow - tStart).count();
        tPrev = tNow;

        fpsAccum += dt;
        fpsFrames++;
        if (fpsAccum >= 0.35) {
            app.fps = fpsFrames / fpsAccum;
            fpsAccum = 0.0;
            fpsFrames = 0;
        }

        app.updateAndRender(dt, tSec);

        HDC hdc = GetDC(hwnd);
        StretchDIBits(hdc, 0, 0, app.viewW, app.viewH,
                      0, 0, app.viewW, app.viewH,
                      app.backbuffer.data(), &app.bmi, DIB_RGB_COLORS, SRCCOPY);
        drawHud(hdc, app);
        ReleaseDC(hwnd, hdc);
    }

    app.stopWorkers();
    g_app = nullptr;
    return 0;
}
