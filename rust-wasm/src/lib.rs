//! Zero-GC Rust -> WebAssembly Spatial-Hash Crowd Collision & Separation Solver
//! Compiles to a tiny ~8KB .wasm module that runs directly in fluffy.html!

const MAX_UNITS: usize = 16384;
const GRID_BUCKETS: usize = 16384; // Power-of-two open-addressed spatial hash table
const GRID_MASK: usize = GRID_BUCKETS - 1;
const CELL_SIZE: f32 = 36.0;
const INV_CELL: f32 = 1.0 / CELL_SIZE;

// Flat static SoA buffers directly accessible from JS via WebAssembly.Memory!
static mut POS_X: [f32; MAX_UNITS] = [0.0; MAX_UNITS];
static mut POS_Y: [f32; MAX_UNITS] = [0.0; MAX_UNITS];
static mut RAD: [f32; MAX_UNITS] = [0.0; MAX_UNITS];

// Linked-list spatial hash grid (zero heap allocations per frame!)
static mut HEAD: [i32; GRID_BUCKETS] = [-1; GRID_BUCKETS];
static mut NEXT: [i32; MAX_UNITS] = [-1; MAX_UNITS];

#[inline(always)]
fn hash_cell(cx: i32, cy: i32) -> usize {
    let h = (cx.wrapping_mul(73856093)) ^ (cy.wrapping_mul(19349663));
    (h as usize) & GRID_MASK
}

#[no_mangle]
pub extern "C" fn get_pos_x_ptr() -> *mut f32 {
    unsafe { POS_X.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn get_pos_y_ptr() -> *mut f32 {
    unsafe { POS_Y.as_mut_ptr() }
}

#[no_mangle]
pub extern "C" fn get_rad_ptr() -> *mut f32 {
    unsafe { RAD.as_mut_ptr() }
}

/// Solves firm unit-to-unit separation in flat Rust SIMD-friendly loops!
#[no_mangle]
pub extern "C" fn solve_separation(count: usize, passes: usize) {
    let n = if count > MAX_UNITS { MAX_UNITS } else { count };
    if n < 2 {
        return;
    }

    unsafe {
        for _ in 0..passes {
            // Reset spatial hash table heads
            for b in 0..GRID_BUCKETS {
                HEAD[b] = -1;
            }
            // Insert all units into spatial hash linked lists
            for i in 0..n {
                let cx = (POS_X[i] * INV_CELL).floor() as i32;
                let cy = (POS_Y[i] * INV_CELL).floor() as i32;
                let b = hash_cell(cx, cy);
                NEXT[i] = HEAD[b];
                HEAD[b] = i as i32;
            }

            // Resolve overlaps in 3x3 cell neighborhood
            for i in 0..n {
                let ax = POS_X[i];
                let ay = POS_Y[i];
                let ra = RAD[i];
                let is_giant_a = ra > 25.0;
                let cx0 = (ax * INV_CELL).floor() as i32;
                let cy0 = (ay * INV_CELL).floor() as i32;

                let mut checks = 0;
                'outer: for dy_c in -1..=1 {
                    for dx_c in -1..=1 {
                        let b = hash_cell(cx0 + dx_c, cy0 + dy_c);
                        let mut cur = HEAD[b];
                        while cur != -1 {
                            let j = cur as usize;
                            cur = NEXT[j];
                            if j <= i {
                                continue;
                            }
                            let rb = RAD[j];
                            let min_d = ra + rb;
                            let dx = POS_X[j] - POS_X[i];
                            let dy = (POS_Y[j] - POS_Y[i]) * 1.3;
                            let d2 = dx * dx + dy * dy;
                            if d2 < min_d * min_d {
                                let (ux, uy, d) = if d2 > 0.0001 {
                                    let dist = d2.sqrt();
                                    (dx / dist, dy / dist, dist)
                                } else {
                                    let ang = ((i as f32) * 1.618 + (j as f32)) % 6.2831853;
                                    (ang.cos(), ang.sin(), 0.0)
                                };
                                let overlap = (min_d - d) * 0.56;
                                let is_giant_b = rb > 25.0;
                                let wa = if is_giant_a && !is_giant_b { 0.15 } else if !is_giant_a && is_giant_b { 0.85 } else { 0.5 };
                                let wb = 1.0 - wa;
                                POS_X[i] -= ux * overlap * (wa * 2.0);
                                POS_Y[i] -= (uy * overlap * (wa * 2.0)) / 1.3;
                                POS_X[j] += ux * overlap * (wb * 2.0);
                                POS_Y[j] += (uy * overlap * (wb * 2.0)) / 1.3;
                            }
                            checks += 1;
                            if checks >= 18 {
                                break 'outer;
                            }
                        }
                    }
                }
            }
        }
    }
}
