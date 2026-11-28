use macroquad::prelude::*;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Team {
    Blue = 0,
    Red = 1,
    Zombie = 2,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum UnitType {
    Melee = 0,
    Archer = 1,
    Shield = 2,
    Gun = 3,
    Giant = 4,
    Rpg = 5,
    Hobbit = 6,
    Zombie = 7,
    Sniper = 8,
    Bomber = 9,
    Savage = 10,
    Arsenal = 11,
    Bulk = 12,
    Flame = 13,
}

impl UnitType {
    fn label(self) -> &'static str {
        match self {
            UnitType::Melee => "1:Fight",
            UnitType::Archer => "2:Bow",
            UnitType::Shield => "3:Shld",
            UnitType::Gun => "4:Gun",
            UnitType::Giant => "5:Giant",
            UnitType::Rpg => "6:RPG",
            UnitType::Hobbit => "7:Hobt",
            UnitType::Zombie => "8:Zomb",
            UnitType::Sniper => "9:Snip",
            UnitType::Bomber => "B:Bomb",
            UnitType::Savage => "V:Savg",
            UnitType::Arsenal => "A:Arsn",
            UnitType::Bulk => "K:Bulk",
            UnitType::Flame => "F:Flme",
        }
    }
    fn all() -> [UnitType; 14] {
        [
            UnitType::Melee,
            UnitType::Archer,
            UnitType::Shield,
            UnitType::Gun,
            UnitType::Giant,
            UnitType::Rpg,
            UnitType::Hobbit,
            UnitType::Zombie,
            UnitType::Sniper,
            UnitType::Bomber,
            UnitType::Savage,
            UnitType::Arsenal,
            UnitType::Bulk,
            UnitType::Flame,
        ]
    }
}

fn team_color(t: Team) -> Color {
    match t {
        Team::Blue => Color::from_rgba(59, 130, 246, 255),
        Team::Red => Color::from_rgba(239, 68, 68, 255),
        Team::Zombie => Color::from_rgba(34, 197, 94, 255),
    }
}

fn team_dark(t: Team) -> Color {
    match t {
        Team::Blue => Color::from_rgba(29, 78, 216, 255),
        Team::Red => Color::from_rgba(153, 27, 27, 255),
        Team::Zombie => Color::from_rgba(21, 128, 61, 255),
    }
}

struct Guy {
    id: u32,
    team: Team,
    ut: UnitType,
    x: f32,
    y: f32,
    vx: f32,
    vy: f32,
    move_vx: f32,
    move_vy: f32,
    scale: f32,
    speed: f32,
    facing: f32,
    hp: f32,
    max_hp: f32,
    attack_cd: f32,
    hop_phase: f32,
    hop_freq: f32,
    hop_side: f32,
    hop_height: f32,
    moving: bool,
    hit_flash: f32,
    muzzle_flash: f32,
    lunge_t: f32,
    lunge_dx: f32,
    lunge_dy: f32,
    leap_active: bool,
    leap_t: f32,
    leap_dur: f32,
    leap_vx: f32,
    leap_vy: f32,
    leap_cd: f32,
    retreat_t: f32,
    retreat_check_t: f32,
    retreat_dx: f32,
    retreat_dy: f32,
    slow_t: f32,
    flame_burst_t: f32,
    jericho_t: f32,
    target_idx: Option<usize>,
    retarget_t: f32,
    alive: bool,
    exploded: bool,
}

struct SavedGuy {
    x: f32,
    y: f32,
    team: Team,
    ut: UnitType,
}

struct Arrow {
    team: Team,
    col: Color,
    x: f32,
    y: f32,
    z: f32,
    vx: f32,
    vy: f32,
    vz: f32,
    grav: f32,
}

struct StuckArrow {
    x: f32,
    y: f32,
    ang: f32,
    col: Color,
}

struct Bullet {
    team: Team,
    is_sniper: bool,
    rem_dmg: f32,
    hit_ids: Vec<u32>,
    x: f32,
    y: f32,
    vx: f32,
    vy: f32,
    life: f32,
}

struct Rocket {
    team: Team,
    x: f32,
    y: f32,
    vx: f32,
    vy: f32,
    life: f32,
}

struct Jericho {
    team: Team,
    x: f32,
    y: f32,
    z: f32,
    ang: f32,
    spd: f32,
    stage: u8,
    size_scale: f32,
    loop_t: f32,
    loop_turn: f32,
    split_t: f32,
    spin_t: f32,
    spin_cd: f32,
    spin_rate: f32,
    target_idx: Option<usize>,
    life: f32,
    trail: Vec<Vec2>,
    sample_acc: f32,
}

struct PaintDrop {
    x: f32,
    y: f32,
    z: f32,
    vx: f32,
    vy: f32,
    vz: f32,
    r: f32,
    col: Color,
}

struct PaintSplat {
    x: f32,
    y: f32,
    r: f32,
    col: Color,
}

struct Shockwave {
    x: f32,
    y: f32,
    max_r: f32,
    t: f32,
    dur: f32,
    col: Color,
}

struct Puff {
    x: f32,
    y: f32,
    vx: f32,
    vy: f32,
    r: f32,
    col: Color,
    t: f32,
    dur: f32,
}

struct SwirlSmoke {
    x: f32,
    y: f32,
    ang: f32,
    spd: f32,
    turn_rate: f32,
    wobble_phase: f32,
    wobble_freq: f32,
    wobble_amp: f32,
    r: f32,
    t: f32,
    dur: f32,
    trail: Vec<Vec2>,
    sample_acc: f32,
    team: Option<Team>,
    dmg: f32,
    hit_ids: Vec<u32>,
}

struct SlashArc {
    x: f32,
    y: f32,
    ang: f32,
    t: f32,
    dur: f32,
    col: Color,
}

// Fast open-addressed linked-list spatial hash grid (zero per-frame heap allocations!)
const GRID_BUCKETS: usize = 16384;
const GRID_MASK: usize = GRID_BUCKETS - 1;
const CELL_SIZE: f32 = 38.0;

struct SpatialGrid {
    head: Vec<i32>,
    next: Vec<i32>,
}

impl SpatialGrid {
    fn new() -> Self {
        Self {
            head: vec![-1; GRID_BUCKETS],
            next: Vec::with_capacity(8192),
        }
    }
    #[inline(always)]
    fn hash(cx: i32, cy: i32) -> usize {
        ((cx.wrapping_mul(73856093) ^ cy.wrapping_mul(19349663)) as usize) & GRID_MASK
    }
    fn rebuild(&mut self, guys: &[Guy]) {
        self.head.fill(-1);
        self.next.resize(guys.len(), -1);
        for (i, g) in guys.iter().enumerate() {
            if !g.alive {
                continue;
            }
            let cx = (g.x / CELL_SIZE).floor() as i32;
            let cy = (g.y / CELL_SIZE).floor() as i32;
            let b = Self::hash(cx, cy);
            self.next[i] = self.head[b];
            self.head[b] = i as i32;
        }
    }
}

fn infect_into_zombie(v: &mut Guy) {
    if v.team == Team::Zombie { return; }
    v.team = Team::Zombie;
    v.max_hp = (v.max_hp * 0.5).round().max(15.0);
    v.hp = v.max_hp;
    v.speed *= 1.70;
    v.hop_freq *= 1.35;
    v.leap_active = false;
    v.attack_cd = 0.22;
    v.hit_flash = 1.0;
}

fn make_guy(id: u32, wx: f32, wy: f32, force_team: Option<Team>, ut: UnitType) -> Guy {
    let team = if ut == UnitType::Zombie {
        Team::Zombie
    } else {
        force_team.unwrap_or(if wx < 0.0 { Team::Blue } else { Team::Red })
    };
    let (scale, speed, hp, hop_freq, hop_height) = match ut {
        UnitType::Giant => (1.54, 136.0, 1400.0, 2.1, 34.0),
        UnitType::Shield => (0.335, 152.0, 260.0, 4.8, 12.0),
        UnitType::Rpg => (0.308, 158.0, 90.0, 6.0, 15.0),
        UnitType::Sniper => (0.308, 155.0, 75.0, 6.0, 15.0),
        UnitType::Archer | UnitType::Gun => (0.308, 176.0, 80.0, 6.0, 15.0),
        UnitType::Hobbit => (0.277, 232.0, 42.0, 7.2, 13.0),
        UnitType::Zombie => (0.285, 305.0, 50.0, 8.6, 14.0),
        UnitType::Bomber => (0.308, 290.0, 55.0, 8.2, 15.0),
        UnitType::Savage => (0.308, 258.0, 82.0, 7.2, 15.0),
        UnitType::Arsenal => (0.36, 86.0, 420.0, 3.0, 8.0),
        UnitType::Bulk => (0.42, 158.0, 340.0, 4.2, 11.0),
        UnitType::Flame => (0.308, 162.0, 90.0, 6.0, 15.0),
        UnitType::Melee => (0.308, 204.0, 100.0, 6.0, 15.0),
    };
    Guy {
        id,
        team,
        ut,
        x: wx,
        y: wy,
        vx: 0.0,
        vy: 0.0,
        move_vx: 0.0,
        move_vy: 0.0,
        scale,
        speed: speed + rand::gen_range(-8.0, 12.0),
        facing: if team == Team::Blue { 1.0 } else { -1.0 },
        hp,
        max_hp: hp,
        attack_cd: rand::gen_range(0.0, 0.35),
        hop_phase: rand::gen_range(0.0, 1.0),
        hop_freq,
        hop_side: if rand::gen_range(0, 2) == 0 { 1.0 } else { -1.0 },
        hop_height,
        moving: false,
        hit_flash: 0.0,
        muzzle_flash: 0.0,
        lunge_t: 0.0,
        lunge_dx: 0.0,
        lunge_dy: 0.0,
        leap_active: false,
        leap_t: 0.0,
        leap_dur: 0.3,
        leap_vx: 0.0,
        leap_vy: 0.0,
        leap_cd: rand::gen_range(0.0, 0.3),
        retreat_t: 0.0,
        retreat_check_t: rand::gen_range(0.35, 0.8),
        retreat_dx: 0.0,
        retreat_dy: 0.0,
        slow_t: 0.0,
        flame_burst_t: 0.0,
        jericho_t: rand::gen_range(1.0, 2.4),
        target_idx: None,
        retarget_t: rand::gen_range(0.0, 0.16),
        alive: true,
        exploded: false,
    }
}

fn draw_quad_curve(p0: Vec2, p1: Vec2, p2: Vec2, thickness: f32, col: Color) {
    let mut prev = p0;
    for step in 1..=6 {
        let t = step as f32 / 6.0;
        let mt = 1.0 - t;
        let cur = p0 * (mt * mt) + p1 * (2.0 * mt * t) + p2 * (t * t);
        draw_line(prev.x, prev.y, cur.x, cur.y, thickness, col);
        prev = cur;
    }
}

fn draw_guy(g: &Guy) {
    let is_hobbit = g.ut == UnitType::Hobbit;
    let leap_arc = if g.leap_active {
        4.0 * g.leap_t * (1.0 - g.leap_t)
    } else {
        0.0
    };
    let arc = if g.moving {
        4.0 * g.hop_phase * (1.0 - g.hop_phase)
    } else {
        0.0
    };
    let air_y = if g.leap_active {
        46.0 * leap_arc
    } else {
        g.hop_height * arc
    };
    let sway = if g.leap_active {
        0.0
    } else {
        arc * 6.5 * g.hop_side
    };
    let lunge_arc = if g.lunge_t > 0.0 {
        (g.lunge_t * std::f32::consts::PI).sin()
    } else {
        0.0
    };

    let s = g.scale;
    let f = g.facing;

    // Soft ground shadow
    let sh_sc = (1.0 - air_y / 65.0).max(0.55);
    draw_ellipse(
        g.x + sway * 0.25,
        g.y + 2.0 * s,
        32.0 * s * sh_sc,
        10.0 * s * sh_sc,
        0.0,
        Color::from_rgba(15, 15, 22, (40.0 * sh_sc) as u8),
    );

    let dx = g.x + sway + g.lunge_dx * lunge_arc * 11.0;
    let dy = g.y - air_y + g.lunge_dy * lunge_arc * 8.0;

    let is_flash = g.hit_flash > 0.0;
    let col = if is_flash { WHITE } else { team_color(g.team) };
    let dark = if is_flash { WHITE } else { team_dark(g.team) };

    let head_y = if is_hobbit { -102.0 } else { -136.0 };

    // Curved noodle legs + cute flat-bottomed feet (matches fluffy.html!)
    draw_quad_curve(
        vec2(dx - 12.0 * s * f, dy - 36.0 * s),
        vec2(dx - 11.0 * s * f, dy - 16.0 * s),
        vec2(dx - 16.0 * s * f, dy - 3.0 * s),
        7.6 * s,
        col,
    );
    draw_line(dx - 17.0 * s * f, dy - 2.0 * s, dx - 4.0 * s * f, dy - 2.0 * s, 8.0 * s, col);

    draw_quad_curve(
        vec2(dx + 12.0 * s * f, dy - 36.0 * s),
        vec2(dx + 14.0 * s * f, dy - 16.0 * s),
        vec2(dx + 8.0 * s * f, dy - 3.0 * s),
        7.6 * s,
        col,
    );
    draw_line(dx + 7.0 * s * f, dy - 2.0 * s, dx + 20.0 * s * f, dy - 2.0 * s, 8.0 * s, col);

    // Curved noodle arms + round ball hands + weapons
    let arm_y = if is_hobbit { -78.0 } else { -100.0 };
    if g.ut != UnitType::Archer && g.ut != UnitType::Rpg && g.ut != UnitType::Sniper && g.ut != UnitType::Bulk {
        draw_quad_curve(
            vec2(dx - 13.0 * s * f, dy + arm_y * s),
            vec2(dx - 40.0 * s * f, dy + (arm_y + 10.0) * s),
            vec2(dx - 44.0 * s * f, dy + (arm_y + 38.0) * s),
            7.6 * s,
            col,
        );
        draw_circle(dx - 44.0 * s * f, dy + (arm_y + 40.0) * s, 7.2 * s, col);
    }

    match g.ut {
        UnitType::Archer => {
            let bx = dx + 36.0 * s * f;
            let by = dy - 126.0 * s;
            // Both arms hold the upward-pointed 1-color bow
            draw_quad_curve(
                vec2(dx - 13.0 * s * f, dy - 100.0 * s),
                vec2(dx + 4.0 * s * f, dy - 108.0 * s),
                vec2(bx - 16.0 * s * f, by + 12.0 * s),
                7.4 * s,
                col,
            );
            draw_circle(bx - 16.0 * s * f, by + 12.0 * s, 6.8 * s, col);
            draw_quad_curve(
                vec2(dx + 13.0 * s * f, dy - 100.0 * s),
                vec2(dx + 28.0 * s * f, dy - 108.0 * s),
                vec2(bx + 6.0 * s * f, by - 4.0 * s),
                7.4 * s,
                col,
            );
            draw_circle(bx + 6.0 * s * f, by - 4.0 * s, 6.8 * s, col);
            // Big curved 1-color bow pointed up
            let top = vec2(bx - 39.0 * s * f, by - 28.0 * s);
            let bot = vec2(bx + 26.0 * s * f, by + 40.0 * s);
            let ctrl = vec2(bx + 24.0 * s * f, by - 26.0 * s);
            draw_quad_curve(top, ctrl, bot, 7.4 * s, col);
            draw_line(top.x, top.y, bx - 16.0 * s * f, by + 12.0 * s, 3.2 * s, col);
            draw_line(bx - 16.0 * s * f, by + 12.0 * s, bot.x, bot.y, 3.2 * s, col);
        }
        UnitType::Gun => {
            let gx = dx + 46.0 * s * f;
            let gy = dy - 96.0 * s;
            draw_quad_curve(
                vec2(dx + 13.0 * s * f, dy - 100.0 * s),
                vec2(dx + 30.0 * s * f, dy - 98.0 * s),
                vec2(gx, gy),
                7.4 * s,
                col,
            );
            draw_circle(gx, gy, 6.8 * s, col);
            let gun_col = if is_flash { WHITE } else { Color::from_rgba(20, 22, 26, 255) };
            draw_line(gx - 4.0 * s * f, gy - 6.0 * s, gx + 28.0 * s * f, gy - 6.0 * s, 12.0 * s, gun_col);
            draw_line(gx + 1.0 * s * f, gy - 2.0 * s, gx - 2.0 * s * f, gy + 16.0 * s, 10.0 * s, gun_col);
            if g.muzzle_flash > 0.0 {
                let mf = g.muzzle_flash;
                let mx = gx + 30.0 * s * f;
                let my = gy - 6.0 * s;
                draw_triangle(vec2(mx, my - 6.0 * s), vec2(mx + 42.0 * s * f * mf, my), vec2(mx, my + 6.0 * s), Color::from_rgba(250, 204, 21, 245));
                draw_triangle(vec2(mx, my - 3.0 * s), vec2(mx + 26.0 * s * f * mf, my), vec2(mx, my + 3.0 * s), Color::from_rgba(255, 253, 230, 255));
            }
        }
        UnitType::Sniper => {
            let gx = dx + 46.0 * s * f;
            let gy = dy - 96.0 * s;
            draw_line(dx - 13.0 * s * f, dy - 100.0 * s, dx + 13.0 * s * f, dy - 94.0 * s, 7.0 * s, col);
            draw_line(dx + 13.0 * s * f, dy - 100.0 * s, gx, gy, 7.0 * s, col);
            let r_dark = if is_flash { WHITE } else { Color::from_rgba(15, 17, 21, 255) };
            let r_mid = if is_flash { WHITE } else { Color::from_rgba(38, 43, 52, 255) };
            draw_line(gx - 48.0 * s * f, gy - 4.0 * s, gx + 66.0 * s * f, gy - 4.0 * s, 9.0 * s, r_dark);
            draw_line(gx - 20.0 * s * f, gy - 17.0 * s, gx + 14.0 * s * f, gy - 17.0 * s, 8.0 * s, r_mid);
            if g.muzzle_flash > 0.0 {
                let mf = g.muzzle_flash;
                let mx = gx + 70.0 * s * f;
                let my = gy - 4.0 * s;
                draw_triangle(vec2(mx, my - 8.0 * s), vec2(mx + 52.0 * s * f * mf, my), vec2(mx, my + 8.0 * s), Color::from_rgba(250, 204, 21, 245));
            }
        }
        UnitType::Rpg => {
            let rx = dx + 14.0 * s * f;
            let ry = dy - 120.0 * s;
            draw_line(dx - 13.0 * s * f, dy - 100.0 * s, dx + 7.0 * s * f, dy - 110.0 * s, 7.0 * s, col);
            draw_line(dx + 13.0 * s * f, dy - 100.0 * s, dx + 31.0 * s * f, dy - 110.0 * s, 7.0 * s, col);
            let tube = if is_flash { WHITE } else { Color::from_rgba(36, 40, 48, 255) };
            let deep = if is_flash { WHITE } else { Color::from_rgba(11, 13, 17, 255) };
            let green = if is_flash { WHITE } else { Color::from_rgba(63, 125, 58, 255) };
            draw_line(rx - 44.0 * s * f, ry, rx - 34.0 * s * f, ry, 18.0 * s, deep);
            draw_line(rx - 36.0 * s * f, ry, rx + 38.0 * s * f, ry, 14.5 * s, tube);
            draw_line(rx - 6.0 * s * f, ry + 7.0 * s, rx - 6.0 * s * f, ry + 19.0 * s, 7.5 * s, deep);
            draw_line(rx + 18.0 * s * f, ry + 7.0 * s, rx + 18.0 * s * f, ry + 19.0 * s, 7.5 * s, deep);
            if g.attack_cd < 1.0 {
                draw_triangle(
                    vec2(rx + 40.0 * s * f, ry - 11.0 * s),
                    vec2(rx + 74.0 * s * f, ry),
                    vec2(rx + 40.0 * s * f, ry + 11.0 * s),
                    green,
                );
            }
        }
        UnitType::Shield => {
            draw_line(dx + 13.0 * s * f, dy - 100.0 * s, dx + 34.0 * s * f, dy - 84.0 * s, 7.6 * s, col);
        }
        UnitType::Bomber => {
            let bx = dx + 36.0 * s * f;
            let by = dy - 84.0 * s;
            draw_line(dx + 13.0 * s * f, dy - 100.0 * s, bx, by, 7.2 * s, col);
            let bcol = if is_flash { WHITE } else { Color::from_rgba(20, 22, 26, 255) };
            draw_circle(bx, by, 24.0 * s, bcol);
            draw_line(bx, by - 24.0 * s, bx + 18.0 * s * f, by - 38.0 * s, 4.0 * s, if is_flash { WHITE } else { Color::from_rgba(180, 83, 9, 255) });
            draw_circle(bx + 20.0 * s * f, by - 38.0 * s, 6.5 * s, if is_flash { WHITE } else { Color::from_rgba(250, 204, 21, 255) });
        }
        UnitType::Savage => {
            let kx = dx + 47.0 * s * f;
            let ky = dy - 88.0 * s;
            draw_quad_curve(
                vec2(dx + 13.0 * s * f, dy - 100.0 * s),
                vec2(dx + 32.0 * s * f, dy - 96.0 * s),
                vec2(kx, ky),
                7.4 * s,
                col,
            );
            draw_circle(kx, ky, 6.8 * s, col);
            let grip = if is_flash { WHITE } else { Color::from_rgba(30, 34, 42, 255) };
            let blade = if is_flash { WHITE } else { Color::from_rgba(203, 213, 225, 255) };
            let edge = if is_flash { WHITE } else { Color::from_rgba(248, 250, 252, 255) };
            draw_line(kx - 8.0 * s * f, ky + 3.0 * s, kx + 4.0 * s * f, ky - 1.0 * s, 7.5 * s, grip);
            draw_triangle(
                vec2(kx + 4.0 * s * f, ky - 6.0 * s),
                vec2(kx + 48.0 * s * f, ky - 16.0 * s),
                vec2(kx + 6.0 * s * f, ky + 4.0 * s),
                blade,
            );
            draw_line(kx + 6.0 * s * f, ky - 4.0 * s, kx + 44.0 * s * f, ky - 14.0 * s, 2.5 * s, edge);
        }
        UnitType::Arsenal => {
            // Flowing black & team-shaded Helldiver cape behind body
            let cape = if is_flash { WHITE } else { Color::from_rgba(20, 23, 30, 255) };
            let amid = if is_flash { WHITE } else { Color::from_rgba(51, 59, 72, 255) };
            let pgrey = if is_flash { WHITE } else { Color::from_rgba(100, 116, 139, 255) };
            draw_triangle(
                vec2(dx - 12.0 * s * f, dy - 106.0 * s),
                vec2(dx - 64.0 * s * f, dy - 12.0 * s),
                vec2(dx - 20.0 * s * f, dy - 18.0 * s),
                cape,
            );
            draw_line(dx - 59.0 * s * f, dy - 18.0 * s, dx - 24.0 * s * f, dy - 22.0 * s, 4.2 * s, col);
            // Little Jericho Missile Pod Backpack behind shoulders!
            let px = dx - 36.0 * s * f;
            draw_rectangle(px - 12.0 * s, dy - 134.0 * s, 24.0 * s, 34.0 * s, amid);
            draw_rectangle(px - 9.0 * s, dy - 131.0 * s, 18.0 * s, 28.0 * s, cape);
            draw_circle(px - 6.0 * s, dy - 135.0 * s, 3.6 * s, pgrey);
            draw_circle(px, dy - 137.0 * s, 3.6 * s, pgrey);
            draw_circle(px + 6.0 * s, dy - 135.0 * s, 3.6 * s, pgrey);
            draw_rectangle(px - 12.0 * s, dy - 110.0 * s, 24.0 * s, 4.0 * s, col);
        }
        UnitType::Bulk => {
            // Massive muscular arms reaching all the way down to the floor!
            draw_quad_curve(
                vec2(dx - 22.0 * s * f, dy - 102.0 * s),
                vec2(dx - 65.0 * s * f, dy - 66.0 * s),
                vec2(dx - 60.0 * s * f, dy - 10.0 * s),
                21.0 * s,
                col,
            );
            draw_circle(dx - 59.0 * s * f, dy - 8.0 * s, 17.0 * s, col);
            draw_quad_curve(
                vec2(dx + 22.0 * s * f, dy - 102.0 * s),
                vec2(dx + 66.0 * s * f, dy - 66.0 * s),
                vec2(dx + 62.0 * s * f, dy - 10.0 * s),
                21.0 * s,
                col,
            );
            draw_circle(dx + 61.0 * s * f, dy - 8.0 * s, 17.0 * s, col);
            draw_ellipse(dx - 34.0 * s, dy - 102.0 * s, 18.0 * s, 14.0 * s, 0.0, col);
            draw_ellipse(dx + 34.0 * s, dy - 102.0 * s, 18.0 * s, 14.0 * s, 0.0, col);
        }
        UnitType::Flame => {
            let tdark = if is_flash { WHITE } else { Color::from_rgba(30, 34, 42, 255) };
            let tred = if is_flash { WHITE } else { Color::from_rgba(220, 38, 38, 255) };
            let steel = if is_flash { WHITE } else { Color::from_rgba(100, 116, 139, 255) };
            // Pressurized fuel tank backpack
            draw_rectangle(dx - 46.0 * s * f - 10.0 * s, dy - 112.0 * s, 20.0 * s, 44.0 * s, tred);
            draw_line(dx - 36.0 * s * f, dy - 68.0 * s, dx + 18.0 * s * f, dy - 78.0 * s, 4.5 * s, tdark);
            // Front arm + chunky flamethrower + pilot flame
            draw_line(dx + 13.0 * s * f, dy - 100.0 * s, dx + 46.0 * s * f, dy - 86.0 * s, 7.2 * s, col);
            let fx = dx + 22.0 * s * f;
            let fy = dy - 88.0 * s;
            draw_line(fx - 6.0 * s * f, fy, fx + 32.0 * s * f, fy, 14.0 * s, tdark);
            draw_line(fx + 10.0 * s * f, fy + 10.0 * s, fx + 32.0 * s * f, fy + 10.0 * s, 9.0 * s, tred);
            draw_line(fx + 28.0 * s * f, fy - 1.0 * s, fx + 72.0 * s * f, fy - 1.0 * s, 8.5 * s, steel);
            draw_circle(fx + 77.0 * s * f, fy - 1.0 * s, 6.2 * s, if is_flash { WHITE } else { Color::from_rgba(249, 115, 22, 255) });
            draw_circle(fx + 77.0 * s * f, fy - 1.0 * s, 3.4 * s, if is_flash { WHITE } else { Color::from_rgba(250, 204, 21, 255) });
        }
        _ => {
            draw_quad_curve(
                vec2(dx + 13.0 * s * f, dy + arm_y * s),
                vec2(dx + 40.0 * s * f, dy + (arm_y + 10.0) * s),
                vec2(dx + 44.0 * s * f, dy + (arm_y + 38.0) * s),
                7.6 * s,
                col,
            );
            draw_circle(dx + 44.0 * s * f, dy + (arm_y + 40.0) * s, 7.2 * s, col);
        }
    }

    // Stacked balls (Hobbit skips middle chest ball!)
    draw_ellipse(dx - 1.0 * s * f, dy - 58.0 * s, 31.0 * s, 29.0 * s, 0.0, col);
    if !is_hobbit {
        draw_ellipse(dx, dy - 98.0 * s, 19.0 * s, 17.0 * s, 0.0, col);
    }
    draw_ellipse(dx + 1.0 * s * f, dy + head_y * s, 28.0 * s, 26.5 * s, 0.0, col);
    // Smooth nose nub
    draw_line(dx + 21.0 * s * f, dy + (head_y + 3.0) * s, dx + 37.0 * s * f, dy + (head_y + 3.5) * s, 12.5 * s, col);

    // One big simple eye (hidden under Arsenal's closed Helldiver visor!)
    if g.ut != UnitType::Arsenal {
        let ex = dx + 3.5 * s * f;
        let ey = dy + (head_y - 2.0) * s;
        draw_ellipse(ex, ey, 14.8 * s, 15.6 * s, 0.0, WHITE);
        draw_ellipse(ex + 4.5 * s * f, ey, 7.2 * s, 7.6 * s, 0.0, if is_flash { WHITE } else { Color::from_rgba(17, 17, 20, 255) });
    }

    // Savage warrior headband
    if g.ut == UnitType::Savage {
        draw_line(dx - 25.0 * s * f, dy + (head_y - 12.0) * s, dx + 26.0 * s * f, dy + (head_y - 10.0) * s, 6.2 * s, dark);
        draw_line(dx - 24.0 * s * f, dy + (head_y - 11.0) * s, dx - 50.0 * s * f, dy + (head_y - 4.0) * s, 5.2 * s, dark);
    }

    // Bulk 6-pack abs + pecs
    if g.ut == UnitType::Bulk && !is_flash {
        draw_line(dx - 20.0 * s, dy - 94.0 * s, dx + 20.0 * s, dy - 94.0 * s, 3.2 * s, dark);
        for row_y in [-82.0_f32, -68.0, -54.0] {
            draw_rectangle(dx - 14.0 * s, dy + row_y * s, 11.0 * s, 9.0 * s, dark);
            draw_rectangle(dx + 3.0 * s, dy + row_y * s, 11.0 * s, 9.0 * s, dark);
        }
    }

    // Arsenal Helldiver Armour + Rotary Minigun (black, grey, and team red/blue shades!)
    if g.ut == UnitType::Arsenal {
        let armor_dark = if is_flash { WHITE } else { Color::from_rgba(20, 23, 30, 255) };
        let armor_mid = if is_flash { WHITE } else { Color::from_rgba(51, 59, 72, 255) };
        let steel = if is_flash { WHITE } else { Color::from_rgba(100, 116, 139, 255) };

        // Chestplate + team-shaded trim & badge
        draw_rectangle(dx - 26.0 * s, dy - 106.0 * s, 52.0 * s, 50.0 * s, armor_dark);
        draw_line(dx - 18.0 * s, dy - 96.0 * s, dx + 18.0 * s, dy - 96.0 * s, 4.0 * s, col);
        draw_circle(dx, dy - 80.0 * s, 8.0 * s, dark);
        draw_circle(dx, dy - 80.0 * s, 4.5 * s, col);
        // Shoulder pauldrons
        draw_ellipse(dx - 25.0 * s, dy - 102.0 * s, 14.0 * s, 10.0 * s, 0.0, armor_mid);
        draw_ellipse(dx + 25.0 * s, dy - 102.0 * s, 14.0 * s, 10.0 * s, 0.0, armor_mid);
        // Helldiver helmet + glowing team-shaded visor
        draw_circle(dx + 1.0 * s * f, dy + (head_y - 2.0) * s, 31.0 * s, armor_dark);
        draw_rectangle(dx - 5.0 * s, dy + (head_y - 34.0) * s, 12.0 * s, 10.0 * s, col);
        draw_line(dx - 6.0 * s * f, dy + (head_y - 4.0) * s, dx + 27.0 * s * f, dy + (head_y - 2.0) * s, 11.0 * s, col);
        // Rotary minigun + barrels
        let mx = dx + 22.0 * s * f;
        let my = dy - 72.0 * s;
        draw_rectangle(mx - 18.0 * s, my - 12.0 * s, 38.0 * s, 22.0 * s, armor_dark);
        draw_rectangle(mx - 8.0 * s, my + 8.0 * s, 18.0 * s, 16.0 * s, armor_mid);
        draw_line(mx + 18.0 * s * f, my - 8.0 * s, mx + 76.0 * s * f, my - 8.0 * s, 3.6 * s, steel);
        draw_line(mx + 18.0 * s * f, my - 2.0 * s, mx + 76.0 * s * f, my - 2.0 * s, 3.6 * s, steel);
        draw_line(mx + 18.0 * s * f, my + 4.0 * s, mx + 76.0 * s * f, my + 4.0 * s, 3.6 * s, steel);
        draw_line(mx + 62.0 * s * f, my - 11.0 * s, mx + 62.0 * s * f, my + 11.0 * s, 6.0 * s, armor_dark);
        draw_line(mx + 64.0 * s * f, my - 11.0 * s, mx + 64.0 * s * f, my + 11.0 * s, 2.5 * s, col);
        // Under-barrel flamethrower nozzle + pilot flame
        draw_line(mx + 18.0 * s * f, my + 14.0 * s, mx + 64.0 * s * f, my + 14.0 * s, 5.5 * s, armor_mid);
        draw_circle(mx + 69.0 * s * f, my + 14.0 * s, 4.5 * s, if is_flash { WHITE } else { Color::from_rgba(249, 115, 22, 255) });
        if g.muzzle_flash > 0.0 {
            let mf = g.muzzle_flash;
            let fx = mx + 78.0 * s * f;
            draw_triangle(vec2(fx, my - 9.0 * s), vec2(fx + 48.0 * s * f * mf, my - 1.0 * s), vec2(fx, my + 7.0 * s), Color::from_rgba(250, 204, 21, 245));
            draw_triangle(vec2(fx, my - 4.0 * s), vec2(fx + 28.0 * s * f * mf, my - 1.0 * s), vec2(fx, my + 3.0 * s), Color::from_rgba(255, 253, 230, 255));
        }
    }

    // 2-Color Helmet & Shield for Shield Tank
    if g.ut == UnitType::Shield {
        // Plume + helmet dome
        draw_circle(dx - 22.0 * s * f, dy + (head_y - 32.0) * s, 11.0 * s, col);
        draw_ellipse(dx, dy + (head_y - 14.0) * s, 28.0 * s, 17.0 * s, 0.0, dark);
        draw_line(dx - 24.0 * s * f, dy + (head_y - 6.0) * s, dx + 26.0 * s * f, dy + (head_y - 10.0) * s, 4.2 * s, col);
        // Heater shield
        let sx = dx + 40.0 * s * f;
        let sy = dy - 80.0 * s;
        draw_rectangle(sx - 18.0 * s, sy - 34.0 * s, 36.0 * s, 44.0 * s, dark);
        draw_triangle(vec2(sx - 18.0 * s, sy + 10.0 * s), vec2(sx + 18.0 * s, sy + 10.0 * s), vec2(sx, sy + 42.0 * s), dark);
        draw_rectangle(sx - 12.0 * s, sy - 27.0 * s, 24.0 * s, 34.0 * s, col);
        draw_triangle(vec2(sx - 12.0 * s, sy + 7.0 * s), vec2(sx + 12.0 * s, sy + 7.0 * s), vec2(sx, sy + 30.0 * s), col);
        draw_line(sx, sy - 26.0 * s, sx, sy + 28.0 * s, 4.8 * s, dark);
        draw_line(sx - 12.0 * s, sy - 4.0 * s, sx + 12.0 * s, sy - 4.0 * s, 4.8 * s, dark);
    }
}

fn window_conf() -> Conf {
    Conf {
        window_title: "Little Guys Battle Simulator (Native Rust)".to_owned(),
        window_width: 1280,
        window_height: 800,
        high_dpi: true,
        ..Default::default()
    }
}

#[macroquad::main(window_conf)]
async fn main() {
    let mut guys: Vec<Guy> = Vec::with_capacity(8192);
    let mut saved: Vec<SavedGuy> = Vec::new();
    let mut arrows: Vec<Arrow> = Vec::new();
    let mut stuck_arrows: Vec<StuckArrow> = Vec::new();
    let mut bullets: Vec<Bullet> = Vec::new();
    let mut rockets: Vec<Rocket> = Vec::new();
    let mut jerichos: Vec<Jericho> = Vec::new();
    let mut paint_drops: Vec<PaintDrop> = Vec::new();
    let mut paint_splats: Vec<PaintSplat> = Vec::new();
    let mut shockwaves: Vec<Shockwave> = Vec::new();
    let mut puffs: Vec<Puff> = Vec::new();
    let mut swirl_smokes: Vec<SwirlSmoke> = Vec::new();
    let mut slashes: Vec<SlashArc> = Vec::new();
    let mut grid = SpatialGrid::new();

    let mut next_id: u32 = 1;
    let mut active_unit = UnitType::Melee;
    let mut brush_size: f32 = 24.0;
    let mut battle_active = false;
    let mut cam_x: f32 = 0.0;
    let mut cam_y: f32 = 0.0;
    let mut cam_zoom: f32 = 1.0;
    let mut screen_shake: f32 = 0.0;
    let mut pan_last: Option<Vec2> = None;

    // Seed starter 5v5
    for i in 0..5 {
        guys.push(make_guy(next_id, -190.0 - (i % 2) as f32 * 34.0, (i as f32 - 2.0) * 36.0, Some(Team::Blue), UnitType::Melee));
        next_id += 1;
        guys.push(make_guy(next_id, 190.0 + (i % 2) as f32 * 34.0, (i as f32 - 2.0) * 36.0, Some(Team::Red), UnitType::Melee));
        next_id += 1;
    }

    let mut blue_list: Vec<usize> = Vec::new();
    let mut red_list: Vec<usize> = Vec::new();
    let mut zombie_list: Vec<usize> = Vec::new();

    loop {
        let dt = get_frame_time().min(0.04);
        let sw = screen_width();
        let sh = screen_height();

        // Keyboard shortcuts
        if is_key_pressed(KeyCode::Key1) { active_unit = UnitType::Melee; }
        if is_key_pressed(KeyCode::Key2) { active_unit = UnitType::Archer; }
        if is_key_pressed(KeyCode::Key3) { active_unit = UnitType::Shield; }
        if is_key_pressed(KeyCode::Key4) { active_unit = UnitType::Gun; }
        if is_key_pressed(KeyCode::Key5) { active_unit = UnitType::Giant; }
        if is_key_pressed(KeyCode::Key6) { active_unit = UnitType::Rpg; }
        if is_key_pressed(KeyCode::Key7) { active_unit = UnitType::Hobbit; }
        if is_key_pressed(KeyCode::Key8) { active_unit = UnitType::Zombie; }
        if is_key_pressed(KeyCode::Key9) { active_unit = UnitType::Sniper; }
        if is_key_pressed(KeyCode::B) { active_unit = UnitType::Bomber; }
        if is_key_pressed(KeyCode::V) { active_unit = UnitType::Savage; }
        if is_key_pressed(KeyCode::A) { active_unit = UnitType::Arsenal; }
        if is_key_pressed(KeyCode::K) { active_unit = UnitType::Bulk; }
        if is_key_pressed(KeyCode::F) { active_unit = UnitType::Flame; }
        if is_key_pressed(KeyCode::LeftBracket) { brush_size = (brush_size - 16.0).max(16.0); }
        if is_key_pressed(KeyCode::RightBracket) { brush_size = (brush_size + 16.0).min(240.0); }

        let do_reset = is_key_pressed(KeyCode::R) || (is_key_pressed(KeyCode::Space) && (battle_active || !saved.is_empty()));
        if do_reset {
            battle_active = false;
            arrows.clear();
            stuck_arrows.clear();
            bullets.clear();
            rockets.clear();
            jerichos.clear();
            paint_drops.clear();
            paint_splats.clear();
            shockwaves.clear();
            puffs.clear();
            swirl_smokes.clear();
            slashes.clear();
            if !saved.is_empty() {
                guys.clear();
                for sg in &saved {
                    guys.push(make_guy(next_id, sg.x, sg.y, Some(sg.team), sg.ut));
                    next_id += 1;
                }
                saved.clear();
            }
        } else if is_key_pressed(KeyCode::Space) {
            saved = guys.iter().map(|g| SavedGuy { x: g.x, y: g.y, team: g.team, ut: g.ut }).collect();
            battle_active = true;
        }
        if is_key_pressed(KeyCode::C) {
            battle_active = false;
            guys.clear();
            saved.clear();
            arrows.clear();
            stuck_arrows.clear();
            bullets.clear();
            rockets.clear();
            jerichos.clear();
            paint_drops.clear();
            paint_splats.clear();
            shockwaves.clear();
            puffs.clear();
            swirl_smokes.clear();
            slashes.clear();
        }

        // Camera zoom & middle-drag pan
        let (_, wheel_y) = mouse_wheel();
        if wheel_y.abs() > 0.01 {
            let factor = if wheel_y > 0.0 { 1.12 } else { 1.0 / 1.12 };
            cam_zoom = (cam_zoom * factor).clamp(0.15, 3.5);
        }
        let mpos = vec2(mouse_position().0, mouse_position().1);
        if is_mouse_button_down(MouseButton::Middle) {
            if let Some(prev) = pan_last {
                cam_x -= (mpos.x - prev.x) / cam_zoom;
                cam_y -= (mpos.y - prev.y) / cam_zoom;
            }
            pan_last = Some(mpos);
        } else {
            pan_last = None;
        }

        let world_mouse = vec2(
            (mpos.x - sw * 0.5) / cam_zoom + cam_x,
            (mpos.y - sh * 0.5) / cam_zoom + cam_y,
        );

        // Spawn / Delete on arena (below top toolbar)
        if mpos.y > 52.0 {
            if is_mouse_button_down(MouseButton::Left) {
                let spacing = if active_unit == UnitType::Giant { 78.0 } else if active_unit == UnitType::Hobbit || active_unit == UnitType::Zombie { 21.0 } else { 25.0 };
                let r = brush_size;
                if r <= 24.0 {
                    let occupied = guys.iter().any(|g| g.alive && (g.x - world_mouse.x).hypot(g.y - world_mouse.y) < spacing);
                    if !occupied {
                        if !battle_active { saved.clear(); }
                        guys.push(make_guy(next_id, world_mouse.x, world_mouse.y, None, active_unit));
                        next_id += 1;
                    }
                } else {
                    let gx0 = ((world_mouse.x - r) / spacing).floor() * spacing;
                    let gx1 = ((world_mouse.x + r) / spacing).ceil() * spacing;
                    let gy0 = ((world_mouse.y - r) / spacing).floor() * spacing;
                    let gy1 = ((world_mouse.y + r) / spacing).ceil() * spacing;
                    let mut py = gy0;
                    while py <= gy1 {
                        let mut px = gx0;
                        while px <= gx1 {
                            let jx = px + rand::gen_range(-spacing * 0.2, spacing * 0.2);
                            let jy = py + rand::gen_range(-spacing * 0.2, spacing * 0.2);
                            if (jx - world_mouse.x).hypot(jy - world_mouse.y) <= r {
                                let occupied = guys.iter().any(|g| g.alive && (g.x - jx).hypot(g.y - jy) < spacing * 0.9);
                                if !occupied {
                                    if !battle_active { saved.clear(); }
                                    guys.push(make_guy(next_id, jx, jy, None, active_unit));
                                    next_id += 1;
                                }
                            }
                            px += spacing;
                        }
                        py += spacing;
                    }
                }
            } else if is_mouse_button_down(MouseButton::Right) {
                let del_r = brush_size.max(32.0);
                guys.retain(|g| (g.x - world_mouse.x).hypot(g.y - 20.0 - world_mouse.y) > del_r);
                if !battle_active { saved.clear(); }
            }
        }

        // Rebuild spatial grid & team lists
        grid.rebuild(&guys);
        blue_list.clear();
        red_list.clear();
        zombie_list.clear();
        for (i, g) in guys.iter().enumerate() {
            if !g.alive { continue; }
            match g.team {
                Team::Blue => blue_list.push(i),
                Team::Red => red_list.push(i),
                Team::Zombie => zombie_list.push(i),
            }
        }

        if screen_shake > 0.0 {
            screen_shake = (screen_shake - dt * 26.0).max(0.0);
        }

        // Simulation step
        let n = guys.len();
        if battle_active {
            for i in 0..n {
                if !guys[i].alive { continue; }
                let prev_x = guys[i].x;
                let prev_y = guys[i].y;

                guys[i].hit_flash = (guys[i].hit_flash - dt * 7.0).max(0.0);
                guys[i].muzzle_flash = (guys[i].muzzle_flash - dt * 9.5).max(0.0);
                guys[i].lunge_t = (guys[i].lunge_t - dt * 5.5).max(0.0);
                guys[i].attack_cd = (guys[i].attack_cd - dt).max(0.0);
                guys[i].leap_cd = (guys[i].leap_cd - dt).max(0.0);
                guys[i].slow_t = (guys[i].slow_t - dt).max(0.0);
                if guys[i].ut == UnitType::Arsenal && guys[i].flame_burst_t >= 3.0 {
                    guys[i].flame_burst_t -= dt;
                    if guys[i].flame_burst_t <= 3.0 { guys[i].flame_burst_t = 0.0; }
                }

                // Knockback velocity
                let vx = guys[i].vx;
                let vy = guys[i].vy;
                if vx.abs() > 0.5 || vy.abs() > 0.5 {
                    guys[i].x += vx * dt;
                    guys[i].y += vy * dt;
                    let damp = 0.04_f32.powf(dt);
                    guys[i].vx *= damp;
                    guys[i].vy *= damp;
                }

                // Target selection (O(1) spatial grid + 12-sample fallback)
                guys[i].retarget_t -= dt;
                let my_team = guys[i].team;
                let mut need_target = guys[i].retarget_t <= 0.0;
                if let Some(ti) = guys[i].target_idx {
                    if ti >= n || !guys[ti].alive || guys[ti].team == my_team {
                        need_target = true;
                    }
                } else {
                    need_target = true;
                }

                if need_target {
                    guys[i].retarget_t = rand::gen_range(0.14, 0.24);
                    let gx = guys[i].x;
                    let gy = guys[i].y;
                    let cx0 = (gx / CELL_SIZE).floor() as i32;
                    let cy0 = (gy / CELL_SIZE).floor() as i32;
                    let mut best_ti: Option<usize> = None;
                    let mut best_score = f32::INFINITY;
                    let mut checks = 0;

                    'near: for dy_c in -2..=2 {
                        for dx_c in -2..=2 {
                            let mut cur = grid.head[SpatialGrid::hash(cx0 + dx_c, cy0 + dy_c)];
                            while cur != -1 {
                                let j = cur as usize;
                                cur = grid.next[j];
                                if guys[j].alive && guys[j].team != my_team {
                                    let d = (guys[j].x - gx).hypot(guys[j].y - gy);
                                    let score = d + rand::gen_range(0.0, 36.0);
                                    if score < best_score {
                                        best_score = score;
                                        best_ti = Some(j);
                                    }
                                    checks += 1;
                                    if checks >= 20 { break 'near; }
                                }
                            }
                        }
                    }

                    if best_ti.is_none() {
                        let enemy_lists: [&Vec<usize>; 2] = match my_team {
                            Team::Blue => [&red_list, &zombie_list],
                            Team::Red => [&blue_list, &zombie_list],
                            Team::Zombie => [&blue_list, &red_list],
                        };
                        let mut best_d = f32::INFINITY;
                        for list in enemy_lists {
                            if list.is_empty() { continue; }
                            let samples = list.len().min(12);
                            for s_idx in 0..samples {
                                let j = if list.len() <= 12 { list[s_idx] } else { list[rand::gen_range(0, list.len())] };
                                if guys[j].alive {
                                    let d = (guys[j].x - gx).hypot(guys[j].y - gy);
                                    if d < best_d { best_d = d; best_ti = Some(j); }
                                }
                            }
                        }
                    }
                    guys[i].target_idx = best_ti;
                }

                if let Some(ti) = guys[i].target_idx {
                    // Arsenal's Jericho missile backpack ALWAYS fires a salvo every 5 seconds!
                    if guys[i].ut == UnitType::Arsenal {
                        guys[i].jericho_t -= dt;
                        if guys[i].jericho_t <= 0.0 {
                            guys[i].jericho_t = 5.0 / if my_team == Team::Zombie { 1.2 } else { 1.0 };
                            let bx = guys[i].x - guys[i].facing * 14.0;
                            let by = guys[i].y - 42.0;
                            let ang = -std::f32::consts::FRAC_PI_2 + rand::gen_range(-0.32, 0.32);
                            let td = if rand::gen_range(0, 2) == 0 { 1.0 } else { -1.0 };
                            jerichos.push(Jericho {
                                team: my_team,
                                x: bx,
                                y: by,
                                z: 30.0,
                                ang,
                                spd: 310.0,
                                stage: 0,
                                size_scale: 1.85,
                                loop_t: 0.52,
                                loop_turn: td * rand::gen_range(6.2, 8.7),
                                split_t: -1.0,
                                spin_t: 0.0,
                                spin_cd: rand::gen_range(0.45, 0.90),
                                spin_rate: 0.0,
                                target_idx: None,
                                life: 5.0,
                                trail: vec![vec2(bx, by - 30.0)],
                                sample_acc: 0.0,
                            });
                        }
                    }
                    let tx = guys[ti].x;
                    let ty = guys[ti].y;
                    let t_ut = guys[ti].ut;
                    let t_mvx = guys[ti].move_vx;
                    let t_mvy = guys[ti].move_vy;
                    let dx = tx - guys[i].x;
                    let dy = ty - guys[i].y;
                    let dist = dx.hypot(dy);
                    if dx.abs() > 2.0 { guys[i].facing = if dx >= 0.0 { 1.0 } else { -1.0 }; }

                    let ut = guys[i].ut;
                    let hp_mult = (0.70 + 0.30 * (guys[i].hp / guys[i].max_hp).clamp(0.0, 1.0)) * if guys[i].slow_t > 0.0 { 0.80 } else { 1.0 };
                    let giant_bonus = if t_ut == UnitType::Giant { 42.0 } else { 0.0 };
                    let is_ranged = matches!(ut, UnitType::Archer | UnitType::Gun | UnitType::Rpg | UnitType::Sniper | UnitType::Arsenal);

                    // Ranged units sometimes panic & run away when a crowd of enemies gets close (cannot shoot while running!)
                    if is_ranged {
                        if guys[i].retreat_t > 0.0 {
                            guys[i].retreat_t -= dt;
                        } else {
                            guys[i].retreat_check_t -= dt;
                            if guys[i].retreat_check_t <= 0.0 {
                                guys[i].retreat_check_t = rand::gen_range(0.45, 0.80);
                                let gx = guys[i].x; let gy = guys[i].y;
                                let cx0 = (gx / CELL_SIZE).floor() as i32;
                                let cy0 = (gy / CELL_SIZE).floor() as i32;
                                let mut near_cnt = 0;
                                let mut ax = 0.0_f32; let mut ay = 0.0_f32;
                                for dy_c in -4..=4 {
                                    for dx_c in -4..=4 {
                                        let mut cur = grid.head[SpatialGrid::hash(cx0 + dx_c, cy0 + dy_c)];
                                        while cur != -1 {
                                            let j = cur as usize;
                                            cur = grid.next[j];
                                            if guys[j].alive && guys[j].team != my_team {
                                                let odx = gx - guys[j].x; let ody = gy - guys[j].y;
                                                let od = odx.hypot(ody);
                                                if od <= 138.0 {
                                                    near_cnt += 1;
                                                    let inv = 1.0 / od.max(0.001);
                                                    ax += odx * inv; ay += ody * inv;
                                                }
                                            }
                                        }
                                    }
                                }
                                let chance = if near_cnt >= 5 { 0.65 } else { 0.42 };
                                if near_cnt >= 3 && rand::gen_range(0.0, 1.0) < chance {
                                    let alen = ax.hypot(ay);
                                    if alen > 0.001 {
                                        guys[i].retreat_dx = ax / alen;
                                        guys[i].retreat_dy = ay / alen;
                                    } else {
                                        let a = rand::gen_range(0.0, std::f32::consts::TAU);
                                        guys[i].retreat_dx = a.cos();
                                        guys[i].retreat_dy = a.sin();
                                    }
                                    guys[i].retreat_t = rand::gen_range(0.70, 1.25);
                                }
                            }
                        }
                    }

                    if is_ranged && guys[i].retreat_t > 0.0 {
                        let rdx = guys[i].retreat_dx;
                        let rdy = guys[i].retreat_dy;
                        guys[i].x += rdx * guys[i].speed * 1.08 * hp_mult * dt;
                        guys[i].y += rdy * guys[i].speed * 1.08 * hp_mult * dt;
                        if rdx.abs() > 0.08 { guys[i].facing = if rdx >= 0.0 { 1.0 } else { -1.0 }; }
                        guys[i].moving = true;
                        guys[i].hop_phase += dt * guys[i].hop_freq * 1.12 * hp_mult;
                        if guys[i].hop_phase >= 1.0 {
                            guys[i].hop_phase -= guys[i].hop_phase.floor();
                            guys[i].hop_side *= -1.0;
                        }
                    } else if (ut == UnitType::Hobbit || ut == UnitType::Savage) && guys[i].leap_active {
                        guys[i].x += guys[i].leap_vx * dt;
                        guys[i].y += guys[i].leap_vy * dt;
                        guys[i].leap_t += dt / guys[i].leap_dur;
                        guys[i].moving = false;
                        if dist <= 28.0 + giant_bonus || guys[i].leap_t >= 1.0 {
                            guys[i].leap_active = false;
                            guys[i].leap_t = 0.0;
                            if dist <= 38.0 + giant_bonus {
                                let inv = if dist > 0.001 { 1.0 / dist } else { 1.0 };
                                let ux = dx * inv; let uy = dy * inv;
                                if ut == UnitType::Savage {
                                    guys[ti].hp -= rand::gen_range(34.0, 46.0);
                                    guys[ti].hit_flash = 1.0;
                                    let kb = 190.0 * if t_ut == UnitType::Giant { 0.12 } else { 1.0 };
                                    guys[ti].vx += ux * kb;
                                    guys[ti].vy += uy * kb * 0.75;
                                    guys[i].attack_cd = 0.22;
                                    slashes.push(SlashArc { x: tx, y: ty - 22.0, ang: uy.atan2(ux), t: 0.0, dur: 0.16, col: if my_team == Team::Zombie { Color::from_rgba(134, 239, 172, 255) } else { WHITE } });
                                } else {
                                    guys[ti].hp -= rand::gen_range(8.0, 13.0);
                                    guys[ti].hit_flash = 1.0;
                                    let kb = 140.0 * if t_ut == UnitType::Giant { 0.08 } else { 1.0 };
                                    guys[ti].vx += ux * kb;
                                    guys[ti].vy += uy * kb * 0.75;
                                    guys[i].vx -= ux * 65.0;
                                    guys[i].vy -= uy * 50.0;
                                }
                                if guys[ti].hp <= 0.0 {
                                    if my_team == Team::Zombie { infect_into_zombie(&mut guys[ti]); }
                                    else { guys[ti].alive = false; }
                                }
                            }
                        }
                    } else if (ut == UnitType::Hobbit || ut == UnitType::Savage) && dist > 34.0 + giant_bonus && dist <= (if ut == UnitType::Savage { 145.0 } else { 125.0 }) + giant_bonus && guys[i].leap_cd <= 0.0 {
                        let dur = (dist / if ut == UnitType::Savage { 420.0 } else { 360.0 }).clamp(0.22, 0.36);
                        guys[i].leap_active = true;
                        guys[i].leap_t = 0.0;
                        guys[i].leap_dur = dur;
                        guys[i].leap_vx = dx / dur;
                        guys[i].leap_vy = dy / dur;
                        guys[i].leap_cd = if ut == UnitType::Savage { rand::gen_range(1.05, 1.40) } else { rand::gen_range(0.85, 1.2) };
                    } else if ut == UnitType::Giant {
                        if dist > 42.0 + giant_bonus {
                            let inv = 1.0 / dist.max(0.001);
                            guys[i].x += dx * inv * guys[i].speed * hp_mult * dt;
                            guys[i].y += dy * inv * guys[i].speed * hp_mult * dt;
                        }
                        guys[i].moving = true;
                        guys[i].hop_phase += dt * guys[i].hop_freq * hp_mult;
                        if guys[i].hop_phase >= 1.0 {
                            guys[i].hop_phase -= guys[i].hop_phase.floor();
                            guys[i].hop_side *= -1.0;
                            let gx = guys[i].x; let gy = guys[i].y;
                            let gteam = guys[i].team;
                            shockwaves.push(Shockwave { x: gx, y: gy, max_r: 130.0, t: 0.0, dur: 0.42, col: team_color(gteam) });
                            screen_shake = (screen_shake + 6.5).min(12.0);
                            // Giant-sized billowing dust clouds on every stomp!
                            for p_i in 0..20 {
                                let ang = (p_i as f32 / 20.0) * std::f32::consts::TAU + rand::gen_range(-0.18, 0.18);
                                let spd = rand::gen_range(65.0, 210.0);
                                puffs.push(Puff {
                                    x: gx + ang.cos() * rand::gen_range(16.0, 40.0),
                                    y: gy + ang.sin() * rand::gen_range(10.0, 24.0),
                                    vx: ang.cos() * spd,
                                    vy: ang.sin() * spd * 0.55 - rand::gen_range(18.0, 44.0),
                                    r: rand::gen_range(12.0, 25.0),
                                    col: Color::from_rgba(156, 134, 102, 145),
                                    t: 0.0,
                                    dur: rand::gen_range(0.45, 0.78),
                                });
                            }
                            let cx0 = (gx / CELL_SIZE).floor() as i32;
                            let cy0 = (gy / CELL_SIZE).floor() as i32;
                            for dy_c in -4..=4 {
                                for dx_c in -4..=4 {
                                    let mut cur = grid.head[SpatialGrid::hash(cx0 + dx_c, cy0 + dy_c)];
                                    while cur != -1 {
                                        let j = cur as usize;
                                        cur = grid.next[j];
                                        if guys[j].alive && guys[j].team != gteam {
                                            let ddx = guys[j].x - gx;
                                            let ddy = guys[j].y - gy;
                                            let dd = ddx.hypot(ddy);
                                            let hit_r = 130.0 + if guys[j].ut == UnitType::Giant { 40.0 } else { 0.0 };
                                            if dd <= hit_r {
                                                let fall = (1.0 - dd / hit_r).max(0.45);
                                                let inv = 1.0 / dd.max(0.001);
                                                let kb_m = if guys[j].ut == UnitType::Giant { 0.2 } else { 1.0 };
                                                guys[j].hp -= rand::gen_range(44.0, 58.0) * fall;
                                                guys[j].hit_flash = 1.0;
                                                guys[j].vx += ddx * inv * 540.0 * fall * kb_m;
                                                guys[j].vy += ddy * inv * 400.0 * fall * kb_m;
                                                if guys[j].hp <= 0.0 {
                                                    if gteam == Team::Zombie { infect_into_zombie(&mut guys[j]); }
                                                    else { guys[j].alive = false; }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    } else {
                        let range = match ut {
                            UnitType::Sniper => 1440.0,
                            UnitType::Archer => 624.0,
                            UnitType::Rpg => 585.0,
                            UnitType::Gun => 532.0,
                            UnitType::Arsenal => 410.0,
                            UnitType::Flame => 245.0 + giant_bonus,
                            UnitType::Bulk => 36.0 + giant_bonus,
                            _ => 27.0 + giant_bonus,
                        };
                        if dist <= range {
                            guys[i].moving = false;
                            guys[i].hop_phase = 0.0;
                            if guys[i].attack_cd <= 0.0 {
                                let inv = 1.0 / dist.max(0.001);
                                let ux = dx * inv; let uy = dy * inv;
                                let cd_div = if my_team == Team::Zombie { 1.20 } else { 1.0 };
                                match ut {
                                    UnitType::Archer => {
                                        guys[i].attack_cd = rand::gen_range(0.85, 1.10) / cd_div;
                                        let sx = guys[i].x + guys[i].facing * 12.0;
                                        let sy = guys[i].y;
                                        let ft = (0.48 + dist / 420.0).clamp(0.58, 1.68);
                                        let px = tx + t_mvx * ft * 0.38;
                                        let py = ty + t_mvy * ft * 0.38;
                                        let ang = rand::gen_range(0.0, std::f32::consts::TAU);
                                        let sr = rand::gen_range(0.0_f32, 1.0).powf(0.7) * 64.0;
                                        let lx = px + ang.cos() * sr;
                                        let ly = py + ang.sin() * sr * 0.72;
                                        let grav = 1150.0;
                                        let vz = (0.5 * grav * ft * ft - 36.0) / ft;
                                        arrows.push(Arrow { team: my_team, col: team_color(my_team), x: sx, y: sy, z: 36.0, vx: (lx - sx) / ft, vy: (ly - sy) / ft, vz, grav });
                                    }
                                    UnitType::Gun => {
                                        guys[i].attack_cd = rand::gen_range(0.95, 1.20) / cd_div;
                                        guys[i].muzzle_flash = 1.0;
                                        let sx = guys[i].x + guys[i].facing * 22.0;
                                        let sy = guys[i].y - 26.0;
                                        let ang = (ty - 22.0 - sy).atan2(tx - sx) + rand::gen_range(-0.05, 0.05);
                                        bullets.push(Bullet { team: my_team, is_sniper: false, rem_dmg: rand::gen_range(36.0, 46.0), hit_ids: Vec::new(), x: sx, y: sy, vx: ang.cos() * 1280.0, vy: ang.sin() * 1280.0, life: ((dist + 75.0) / 1280.0).min(0.85) });
                                    }
                                    UnitType::Arsenal => {
                                        let tick = rand::gen_range(0.075, 0.105) / cd_div;
                                        guys[i].attack_cd = tick;
                                        guys[i].muzzle_flash = 1.05;
                                        let sx = guys[i].x + guys[i].facing * 32.0;
                                        let sy = guys[i].y - 25.0 + rand::gen_range(-3.0, 3.0);
                                        let ang = (ty - 22.0 - sy).atan2(tx - sx) + rand::gen_range(-0.12, 0.12);
                                        bullets.push(Bullet { team: my_team, is_sniper: false, rem_dmg: rand::gen_range(11.0, 16.0), hit_ids: Vec::new(), x: sx, y: sy, vx: ang.cos() * 1420.0, vy: ang.sin() * 1420.0, life: ((dist + 90.0) / 1420.0).min(0.55) });
                                        // Arsenal's under-barrel flamethrower also fires when enemies get within 245px!
                                        if dist <= 245.0 + giant_bonus && guys[i].flame_burst_t < 3.0 {
                                            guys[i].flame_burst_t += tick;
                                            if guys[i].flame_burst_t >= 3.0 { guys[i].flame_burst_t = 4.0; }
                                            let base_ang = (ty - 22.0 - sy).atan2(tx - sx);
                                            for _ in 0..2 {
                                                let fang = base_ang + rand::gen_range(-0.17, 0.17);
                                                let td = if rand::gen_range(0, 2) == 0 { 1.0 } else { -1.0 };
                                                swirl_smokes.push(SwirlSmoke {
                                                    x: sx,
                                                    y: sy,
                                                    ang: fang,
                                                    spd: rand::gen_range(360.0, 500.0),
                                                    turn_rate: td * rand::gen_range(0.35, 0.95),
                                                    wobble_phase: rand::gen_range(0.0, std::f32::consts::TAU),
                                                    wobble_freq: rand::gen_range(7.0, 12.0),
                                                    wobble_amp: rand::gen_range(0.4, 1.0),
                                                    r: rand::gen_range(5.2, 9.4),
                                                    t: 0.0,
                                                    dur: rand::gen_range(0.58, 0.86),
                                                    trail: vec![vec2(sx, sy)],
                                                    sample_acc: 0.0,
                                                    team: Some(my_team),
                                                    dmg: rand::gen_range(7.0, 10.0),
                                                    hit_ids: Vec::new(),
                                                });
                                            }
                                        }
                                    }
                                    UnitType::Flame => {
                                        let tick = rand::gen_range(0.10, 0.13) / cd_div;
                                        guys[i].flame_burst_t += tick;
                                        if guys[i].flame_burst_t >= 3.0 {
                                            guys[i].flame_burst_t = 0.0;
                                            guys[i].attack_cd = 1.6 / cd_div;
                                            puffs.push(Puff {
                                                x: guys[i].x - guys[i].facing * 12.0,
                                                y: guys[i].y - 30.0,
                                                vx: -guys[i].facing * 24.0,
                                                vy: -28.0,
                                                r: 5.5,
                                                col: Color::from_rgba(180, 184, 192, 160),
                                                t: 0.0,
                                                dur: 0.45,
                                            });
                                        } else {
                                            guys[i].attack_cd = tick;
                                        }
                                        let sx = guys[i].x + guys[i].facing * 28.0;
                                        let sy = guys[i].y - 26.0;
                                        let base_ang = (ty - 22.0 - sy).atan2(tx - sx);
                                        for _ in 0..2 {
                                            let ang = base_ang + rand::gen_range(-0.17, 0.17);
                                            let td = if rand::gen_range(0, 2) == 0 { 1.0 } else { -1.0 };
                                            swirl_smokes.push(SwirlSmoke {
                                                x: sx,
                                                y: sy,
                                                ang,
                                                spd: rand::gen_range(360.0, 500.0),
                                                turn_rate: td * rand::gen_range(0.35, 0.95),
                                                wobble_phase: rand::gen_range(0.0, std::f32::consts::TAU),
                                                wobble_freq: rand::gen_range(7.0, 12.0),
                                                wobble_amp: rand::gen_range(0.4, 1.0),
                                                r: rand::gen_range(5.2, 9.4),
                                                t: 0.0,
                                                dur: rand::gen_range(0.58, 0.86),
                                                trail: vec![vec2(sx, sy)],
                                                sample_acc: 0.0,
                                                team: Some(my_team),
                                                dmg: rand::gen_range(4.5, 6.5),
                                                hit_ids: Vec::new(),
                                            });
                                        }
                                    }
                                    UnitType::Sniper => {
                                        guys[i].attack_cd = rand::gen_range(3.4, 4.0) / cd_div;
                                        guys[i].muzzle_flash = 1.2;
                                        let sx = guys[i].x + guys[i].facing * 36.0;
                                        let sy = guys[i].y - 31.0;
                                        let ang = (ty - 22.0 - sy).atan2(tx - sx) + rand::gen_range(-0.008, 0.008);
                                        bullets.push(Bullet { team: my_team, is_sniper: true, rem_dmg: 400.0, hit_ids: Vec::new(), x: sx, y: sy, vx: ang.cos() * 2150.0, vy: ang.sin() * 2150.0, life: 2.5 });
                                    }
                                    UnitType::Rpg => {
                                        guys[i].attack_cd = rand::gen_range(10.4, 12.3) / cd_div;
                                        let sx = guys[i].x + guys[i].facing * 24.0;
                                        let sy = guys[i].y - 34.0;
                                        let ang = (ty - 22.0 - sy).atan2(tx - sx) + rand::gen_range(-0.04, 0.04);
                                        rockets.push(Rocket { team: my_team, x: sx, y: sy, vx: ang.cos() * 520.0, vy: ang.sin() * 520.0, life: 1.88 });
                                    }
                                    UnitType::Bomber => {
                                        guys[i].hp = 0.0;
                                        guys[i].alive = false;
                                    }
                                    _ => {
                                        guys[i].lunge_t = 1.0;
                                        guys[i].lunge_dx = ux;
                                        guys[i].lunge_dy = uy;
                                        let (cd, dmg, kb) = match ut {
                                            UnitType::Zombie => (rand::gen_range(0.22, 0.30), rand::gen_range(9.0, 13.5), 165.0),
                                            UnitType::Savage => (rand::gen_range(0.25, 0.35) / cd_div, rand::gen_range(32.0, 44.0), 210.0),
                                            UnitType::Bulk => (rand::gen_range(0.60, 0.76) / cd_div, rand::gen_range(44.0, 58.0), 840.0),
                                            UnitType::Shield => (rand::gen_range(0.48, 0.64) / cd_div, rand::gen_range(16.0, 24.0), 360.0),
                                            UnitType::Hobbit => (rand::gen_range(0.34, 0.48) / cd_div, rand::gen_range(7.0, 12.0), 140.0),
                                            _ => (rand::gen_range(0.36, 0.50) / cd_div, rand::gen_range(20.0, 30.0), 260.0),
                                        };
                                        guys[i].attack_cd = cd;
                                        guys[ti].hp -= dmg;
                                        guys[ti].hit_flash = 1.0;
                                        if ut == UnitType::Savage {
                                            slashes.push(SlashArc { x: tx, y: ty - 22.0, ang: uy.atan2(ux), t: 0.0, dur: 0.16, col: if my_team == Team::Zombie { Color::from_rgba(134, 239, 172, 255) } else { WHITE } });
                                        }
                                        let kb_m = if t_ut == UnitType::Giant { if ut == UnitType::Bulk { 0.38 } else { 0.14 } } else { 1.0 };
                                        guys[ti].vx += ux * kb * kb_m;
                                        guys[ti].vy += uy * kb * 0.78 * kb_m;
                                        if guys[ti].hp <= 0.0 {
                                            if my_team == Team::Zombie {
                                                infect_into_zombie(&mut guys[ti]);
                                            } else {
                                                guys[ti].alive = false;
                                            }
                                        }
                                    }
                                }
                            }
                        } else {
                            let inv = 1.0 / dist.max(0.001);
                            guys[i].x += dx * inv * guys[i].speed * hp_mult * dt;
                            guys[i].y += dy * inv * guys[i].speed * hp_mult * dt;
                            guys[i].moving = true;
                            guys[i].hop_phase += dt * guys[i].hop_freq * hp_mult;
                            if guys[i].hop_phase >= 1.0 {
                                guys[i].hop_phase -= guys[i].hop_phase.floor();
                                guys[i].hop_side *= -1.0;
                            }
                        }
                    }
                }

                if dt > 0.001 {
                    let ivx = (guys[i].x - prev_x) / dt;
                    let ivy = (guys[i].y - prev_y) / dt;
                    guys[i].move_vx += (ivx - guys[i].move_vx) * (dt * 8.0).min(1.0);
                    guys[i].move_vy += (ivy - guys[i].move_vy) * (dt * 8.0).min(1.0);
                }
            }
        }

        // Update arrows
        let mut i = arrows.len();
        while i > 0 {
            i -= 1;
            arrows[i].x += arrows[i].vx * dt;
            arrows[i].y += arrows[i].vy * dt;
            arrows[i].vz -= arrows[i].grav * dt;
            arrows[i].z += arrows[i].vz * dt;
            let mut hit = false;
            if arrows[i].z < 210.0 && arrows[i].z > -4.0 {
                let ax = arrows[i].x; let ay = arrows[i].y; let az = arrows[i].z; let ateam = arrows[i].team;
                let cx0 = (ax / CELL_SIZE).floor() as i32;
                let cy0 = (ay / CELL_SIZE).floor() as i32;
                'ah: for dy_c in -2..=2 {
                    for dx_c in -2..=2 {
                        let mut cur = grid.head[SpatialGrid::hash(cx0 + dx_c, cy0 + dy_c)];
                        while cur != -1 {
                            let j = cur as usize;
                            cur = grid.next[j];
                            if guys[j].alive && guys[j].team != ateam {
                                let is_g = guys[j].ut == UnitType::Giant;
                                if az < (if is_g { 210.0 } else { 42.0 }) && (guys[j].x - ax).hypot(guys[j].y - ay) < (if is_g { 56.0 } else { 18.0 }) {
                                    let dm = if guys[j].ut == UnitType::Shield { 0.32 } else { 1.0 };
                                    guys[j].hp -= rand::gen_range(24.0, 32.0) * dm;
                                    guys[j].hit_flash = 1.0;
                                    if guys[j].hp <= 0.0 {
                                        if ateam == Team::Zombie { infect_into_zombie(&mut guys[j]); }
                                        else { guys[j].alive = false; }
                                    }
                                    hit = true;
                                    break 'ah;
                                }
                            }
                        }
                    }
                }
            }
            if hit {
                arrows.swap_remove(i);
            } else if arrows[i].z <= 0.0 {
                let ang = (arrows[i].vy - arrows[i].vz).atan2(arrows[i].vx);
                stuck_arrows.push(StuckArrow { x: arrows[i].x, y: arrows[i].y, ang, col: arrows[i].col });
                if stuck_arrows.len() > 1500 { stuck_arrows.remove(0); }
                arrows.swap_remove(i);
            }
        }

        // Update bullets (Gun + Overflow-Piercing Sniper!)
        let mut i = bullets.len();
        while i > 0 {
            i -= 1;
            let subs = if bullets[i].is_sniper { 5 } else { 3 };
            let sdt = dt / subs as f32;
            let mut rem = false;
            for _ in 0..subs {
                if rem { break; }
                bullets[i].x += bullets[i].vx * sdt;
                bullets[i].y += bullets[i].vy * sdt;
                bullets[i].life -= sdt;
                let bx = bullets[i].x; let by = bullets[i].y; let bteam = bullets[i].team;
                let cx0 = (bx / CELL_SIZE).floor() as i32;
                let cy0 = ((by + 22.0) / CELL_SIZE).floor() as i32;
                'bh: for dy_c in -2..=2 {
                    for dx_c in -2..=2 {
                        let mut cur = grid.head[SpatialGrid::hash(cx0 + dx_c, cy0 + dy_c)];
                        while cur != -1 {
                            let j = cur as usize;
                            cur = grid.next[j];
                            if guys[j].alive && guys[j].team != bteam && !bullets[i].hit_ids.contains(&guys[j].id) {
                                let is_g = guys[j].ut == UnitType::Giant;
                                let hcy = guys[j].y - if is_g { 95.0 } else { 22.0 };
                                if (guys[j].x - bx).hypot(hcy - by) < (if is_g { 58.0 } else { 16.0 }) {
                                    let spd = bullets[i].vx.hypot(bullets[i].vy).max(1.0);
                                    let ux = bullets[i].vx / spd; let uy = bullets[i].vy / spd;
                                    if bullets[i].is_sniper {
                                        bullets[i].hit_ids.push(guys[j].id);
                                        let dealt = guys[j].hp.min(bullets[i].rem_dmg);
                                        guys[j].hp -= dealt;
                                        bullets[i].rem_dmg -= dealt;
                                        guys[j].hit_flash = 1.0;
                                        let kbm = if is_g { 0.16 } else { 1.0 };
                                        guys[j].vx += ux * 420.0 * kbm;
                                        guys[j].vy += uy * 300.0 * kbm;
                                        if guys[j].hp <= 0.0 {
                                            if bteam == Team::Zombie { infect_into_zombie(&mut guys[j]); }
                                            else { guys[j].alive = false; }
                                        }
                                        if bullets[i].rem_dmg <= 0.5 { rem = true; break 'bh; }
                                    } else {
                                        let dm = if guys[j].ut == UnitType::Shield { 0.45 } else { 1.0 };
                                        guys[j].hp -= bullets[i].rem_dmg * dm;
                                        guys[j].hit_flash = 1.0;
                                        guys[j].vx += ux * 280.0;
                                        guys[j].vy += uy * 210.0;
                                        if guys[j].hp <= 0.0 {
                                            if bteam == Team::Zombie { infect_into_zombie(&mut guys[j]); }
                                            else { guys[j].alive = false; }
                                        }
                                        rem = true;
                                        break 'bh;
                                    }
                                }
                            }
                        }
                    }
                }
                if !rem && bullets[i].life <= 0.0 {
                    rem = true;
                }
            }
            if rem { bullets.swap_remove(i); }
        }

        // Update RPG rockets -> paint droplet explosions!
        let mut i = rockets.len();
        while i > 0 {
            i -= 1;
            rockets[i].x += rockets[i].vx * dt;
            rockets[i].y += rockets[i].vy * dt;
            rockets[i].life -= dt;
            let rx = rockets[i].x; let ry = rockets[i].y; let rteam = rockets[i].team;
            let mut boom = rockets[i].life <= 0.0;
            // Rocket-vs-Rocket midair collision -> both explode!
            if !boom {
                for k in 0..rockets.len() {
                    if k != i && (rockets[k].x - rx).hypot(rockets[k].y - ry) < 22.0 {
                        boom = true;
                        rockets[k].life = 0.0;
                        break;
                    }
                }
            }
            if !boom {
                let cx0 = (rx / CELL_SIZE).floor() as i32;
                let cy0 = ((ry + 22.0) / CELL_SIZE).floor() as i32;
                'rh: for dy_c in -2..=2 {
                    for dx_c in -2..=2 {
                        let mut cur = grid.head[SpatialGrid::hash(cx0 + dx_c, cy0 + dy_c)];
                        while cur != -1 {
                            let j = cur as usize;
                            cur = grid.next[j];
                            if guys[j].alive && guys[j].team != rteam {
                                let is_g = guys[j].ut == UnitType::Giant;
                                if (guys[j].x - rx).hypot(guys[j].y - (if is_g { 95.0 } else { 22.0 }) - ry) < (if is_g { 62.0 } else { 21.0 }) {
                                    boom = true;
                                    break 'rh;
                                }
                            }
                        }
                    }
                }
            }
            if boom {
                let col = team_color(rteam);
                shockwaves.push(Shockwave { x: rx, y: ry + 18.0, max_r: 86.0, t: 0.0, dur: 0.28, col });
                paint_splats.push(PaintSplat { x: rx, y: ry + 18.0, r: 18.0, col });
                for _ in 0..20 {
                    let ang = rand::gen_range(0.0, std::f32::consts::TAU);
                    let spd = rand::gen_range(45.0, 210.0);
                    paint_drops.push(PaintDrop { x: rx, y: ry + 18.0, z: 12.0, vx: ang.cos() * spd, vy: ang.sin() * spd * 0.72, vz: rand::gen_range(140.0, 340.0), r: rand::gen_range(3.0, 7.0), col });
                }
                let cx0 = (rx / CELL_SIZE).floor() as i32;
                let cy0 = ((ry + 18.0) / CELL_SIZE).floor() as i32;
                for dy_c in -3..=3 {
                    for dx_c in -3..=3 {
                        let mut cur = grid.head[SpatialGrid::hash(cx0 + dx_c, cy0 + dy_c)];
                        while cur != -1 {
                            let j = cur as usize;
                            cur = grid.next[j];
                            if guys[j].alive && guys[j].team != rteam {
                                let ddx = guys[j].x - rx; let ddy = guys[j].y - (ry + 18.0);
                                let dd = ddx.hypot(ddy);
                                if dd <= 105.0 {
                                    let fall = (1.0 - dd / 105.0).max(0.4);
                                    let inv = 1.0 / dd.max(0.001);
                                    guys[j].hp -= rand::gen_range(83.0, 104.0) * fall;
                                    guys[j].hit_flash = 1.0;
                                    guys[j].vx += ddx * inv * 480.0 * fall;
                                    guys[j].vy += ddy * inv * 360.0 * fall;
                                    if guys[j].hp <= 0.0 {
                                        if rteam == Team::Zombie { infect_into_zombie(&mut guys[j]); }
                                        else { guys[j].alive = false; }
                                    }
                                }
                            }
                        }
                    }
                }
                rockets.swap_remove(i);
            }
        }

        // Update Arsenal Jericho cluster missiles: 1 big -> 2 -> (on target) 4 -> (0.5s later) 8 fast spinny micro-missiles!
        let mut new_jerichos: Vec<Jericho> = Vec::new();
        let mut i = jerichos.len();
        while i > 0 {
            i -= 1;
            jerichos[i].life -= dt;
            let mteam = jerichos[i].team;
            let mut split_out = false;
            let pick_far = |mx: f32, my: f32| -> Option<usize> {
                let enemy_lists: [&Vec<usize>; 2] = match mteam {
                    Team::Blue => [&red_list, &zombie_list],
                    Team::Red => [&blue_list, &zombie_list],
                    Team::Zombie => [&blue_list, &red_list],
                };
                let mut best_ti = None;
                let mut best_d = -1.0_f32;
                for list in enemy_lists {
                    if list.is_empty() { continue; }
                    let samples = list.len().min(14);
                    for s_idx in 0..samples {
                        let j = if list.len() <= 14 { list[s_idx] } else { list[rand::gen_range(0, list.len())] };
                        if guys[j].alive {
                            let d = (guys[j].x - mx).hypot(guys[j].y - my);
                            if d > best_d { best_d = d; best_ti = Some(j); }
                        }
                    }
                }
                best_ti
            };

            if jerichos[i].loop_t > 0.0 {
                jerichos[i].loop_t -= dt;
                jerichos[i].ang += jerichos[i].loop_turn * dt;
                jerichos[i].z = (jerichos[i].z + 95.0 * dt).min(115.0);
                let a = jerichos[i].ang; let spd = jerichos[i].spd;
                jerichos[i].x += a.cos() * spd * dt;
                jerichos[i].y += a.sin() * spd * dt;
                if jerichos[i].loop_t <= 0.0 {
                    let mx = jerichos[i].x; let my = jerichos[i].y; let mz = jerichos[i].z;
                    if jerichos[i].stage == 0 {
                        for side in [-1.0_f32, 1.0] {
                            new_jerichos.push(Jericho {
                                team: mteam, x: mx, y: my, z: mz,
                                ang: a + side * 0.48, spd: rand::gen_range(365.0, 410.0),
                                stage: 1, size_scale: 1.32,
                                loop_t: rand::gen_range(0.34, 0.44), loop_turn: side * rand::gen_range(9.0, 12.5),
                                split_t: -1.0, spin_t: 0.0, spin_cd: 0.45, spin_rate: 0.0,
                                target_idx: None, life: 4.5, trail: vec![vec2(mx, my - mz)], sample_acc: 0.0,
                            });
                        }
                        split_out = true;
                    } else if jerichos[i].stage == 1 {
                        for side in [-1.0_f32, 1.0] {
                            new_jerichos.push(Jericho {
                                team: mteam, x: mx, y: my, z: mz,
                                ang: a + side * 0.44, spd: rand::gen_range(430.0, 485.0),
                                stage: 2, size_scale: 0.98,
                                loop_t: 0.0, loop_turn: 0.0,
                                split_t: 0.50, spin_t: 0.0, spin_cd: 0.65, spin_rate: 0.0,
                                target_idx: pick_far(mx, my), life: 4.2, trail: vec![vec2(mx, my - mz)], sample_acc: 0.0,
                            });
                        }
                        split_out = true;
                    } else {
                        jerichos[i].target_idx = pick_far(mx, my);
                    }
                }
            } else {
                if jerichos[i].stage == 2 && jerichos[i].split_t > 0.0 {
                    jerichos[i].split_t -= dt;
                    if jerichos[i].split_t <= 0.0 {
                        let mx = jerichos[i].x; let my = jerichos[i].y; let mz = jerichos[i].z;
                        let a = jerichos[i].ang; let sp = (jerichos[i].spd + 45.0).max(480.0);
                        for side in [-1.0_f32, 1.0] {
                            new_jerichos.push(Jericho {
                                team: mteam, x: mx, y: my, z: mz,
                                ang: a + side * 0.40, spd: sp,
                                stage: 3, size_scale: 0.72,
                                loop_t: 0.0, loop_turn: 0.0,
                                split_t: -1.0, spin_t: 0.0, spin_cd: rand::gen_range(0.22, 0.64), spin_rate: 0.0,
                                target_idx: pick_far(mx, my), life: 4.0, trail: vec![vec2(mx, my - mz)], sample_acc: 0.0,
                            });
                        }
                        split_out = true;
                    }
                }
                if !split_out {
                    let mut valid = false;
                    if let Some(ti) = jerichos[i].target_idx {
                        if ti < guys.len() && guys[ti].alive && guys[ti].team != mteam { valid = true; }
                    }
                    if !valid {
                        jerichos[i].target_idx = pick_far(jerichos[i].x, jerichos[i].y);
                    }
                    jerichos[i].spd = (jerichos[i].spd + 380.0 * dt).min(690.0);
                    if jerichos[i].spin_t > 0.0 {
                        jerichos[i].spin_t -= dt;
                        jerichos[i].ang += jerichos[i].spin_rate * dt;
                    } else if let Some(ti) = jerichos[i].target_idx {
                        let tx = guys[ti].x; let ty = guys[ti].y - 16.0;
                        let dist = (tx - jerichos[i].x).hypot(ty - jerichos[i].y);
                        jerichos[i].spin_cd -= dt;
                        if jerichos[i].stage >= 3 && jerichos[i].spin_cd <= 0.0 && dist > 135.0 {
                            jerichos[i].spin_t = rand::gen_range(0.24, 0.38);
                            let sd = if rand::gen_range(0, 2) == 0 { 1.0 } else { -1.0 };
                            jerichos[i].spin_rate = sd * rand::gen_range(16.0, 21.0);
                            jerichos[i].spin_cd = rand::gen_range(0.55, 1.15);
                        } else {
                            let desired = (ty - jerichos[i].y).atan2(tx - jerichos[i].x);
                            let mut diff = desired - jerichos[i].ang;
                            while diff > std::f32::consts::PI { diff -= std::f32::consts::TAU; }
                            while diff < -std::f32::consts::PI { diff += std::f32::consts::TAU; }
                            let max_turn = 5.8 * dt;
                            jerichos[i].ang += diff.clamp(-max_turn, max_turn);
                        }
                        let tz = (dist * 0.24).min(95.0);
                        jerichos[i].z += (tz - jerichos[i].z) * (dt * 5.5).min(1.0);
                    } else {
                        jerichos[i].z = (jerichos[i].z - 140.0 * dt).max(0.0);
                    }
                    let a = jerichos[i].ang; let spd = jerichos[i].spd;
                    jerichos[i].x += a.cos() * spd * dt;
                    jerichos[i].y += a.sin() * spd * dt;
                }
            }
            if split_out {
                jerichos.swap_remove(i);
                continue;
            }
            jerichos[i].sample_acc += dt;
            if jerichos[i].sample_acc >= 0.015 {
                jerichos[i].sample_acc = 0.0;
                let p = vec2(jerichos[i].x, jerichos[i].y - jerichos[i].z);
                jerichos[i].trail.push(p);
                if jerichos[i].trail.len() > 18 { jerichos[i].trail.remove(0); }
            }
            let mx = jerichos[i].x; let my = jerichos[i].y; let mz = jerichos[i].z;
            let mut boom = jerichos[i].life <= 0.0 || (jerichos[i].loop_t <= 0.0 && mz <= 2.0);
            if !boom && jerichos[i].loop_t <= 0.0 && mz < 45.0 {
                let cx0 = (mx / CELL_SIZE).floor() as i32;
                let cy0 = (my / CELL_SIZE).floor() as i32;
                'jh: for dy_c in -2..=2 {
                    for dx_c in -2..=2 {
                        let mut cur = grid.head[SpatialGrid::hash(cx0 + dx_c, cy0 + dy_c)];
                        while cur != -1 {
                            let j = cur as usize;
                            cur = grid.next[j];
                            if guys[j].alive && guys[j].team != mteam {
                                let hr = if guys[j].ut == UnitType::Giant { 54.0 } else { 20.0 };
                                if (guys[j].x - mx).hypot(guys[j].y - my) < hr {
                                    boom = true;
                                    break 'jh;
                                }
                            }
                        }
                    }
                }
            }
            if boom {
                shockwaves.push(Shockwave { x: mx, y: my, max_r: 52.0, t: 0.0, dur: 0.24, col: Color::from_rgba(249, 115, 22, 255) });
                screen_shake = (screen_shake + 2.2).min(12.0);
                for _ in 0..10 {
                    let ang = rand::gen_range(0.0, std::f32::consts::TAU);
                    let td = if rand::gen_range(0, 2) == 0 { 1.0 } else { -1.0 };
                    swirl_smokes.push(SwirlSmoke {
                        x: mx,
                        y: my - 10.0,
                        ang,
                        spd: rand::gen_range(45.0, 160.0),
                        turn_rate: td * rand::gen_range(2.2, 5.7),
                        wobble_phase: rand::gen_range(0.0, std::f32::consts::TAU),
                        wobble_freq: rand::gen_range(8.0, 14.0),
                        wobble_amp: 1.5,
                        r: rand::gen_range(3.4, 6.6),
                        t: 0.0,
                        dur: rand::gen_range(0.42, 0.67),
                        trail: vec![vec2(mx, my - 10.0)],
                        sample_acc: 0.0,
                        team: None,
                        dmg: 0.0,
                        hit_ids: Vec::new(),
                    });
                }
                let cx0 = (mx / CELL_SIZE).floor() as i32;
                let cy0 = (my / CELL_SIZE).floor() as i32;
                for dy_c in -2..=2 {
                    for dx_c in -2..=2 {
                        let mut cur = grid.head[SpatialGrid::hash(cx0 + dx_c, cy0 + dy_c)];
                        while cur != -1 {
                            let j = cur as usize;
                            cur = grid.next[j];
                            if guys[j].alive && guys[j].team != mteam {
                                let ddx = guys[j].x - mx; let ddy = guys[j].y - my;
                                let dd = ddx.hypot(ddy);
                                let hr = 52.0 + if guys[j].ut == UnitType::Giant { 35.0 } else { 0.0 };
                                if dd <= hr {
                                    let fall = (1.0 - dd / hr).max(0.45);
                                    let inv = 1.0 / dd.max(0.001);
                                    let kbm = if guys[j].ut == UnitType::Giant { 0.15 } else { 1.0 };
                                    guys[j].hp -= rand::gen_range(34.0, 48.0) * fall;
                                    guys[j].hit_flash = 1.0;
                                    guys[j].vx += ddx * inv * 260.0 * fall * kbm;
                                    guys[j].vy += ddy * inv * 195.0 * fall * kbm;
                                    if guys[j].hp <= 0.0 {
                                        if mteam == Team::Zombie && guys[j].ut != UnitType::Bomber && guys[j].ut != UnitType::Arsenal {
                                            infect_into_zombie(&mut guys[j]);
                                        } else {
                                            guys[j].alive = false;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                jerichos.swap_remove(i);
            }
        }
        jerichos.extend(new_jerichos);

        // Update paint drops -> paint the tan floor!
        let mut i = paint_drops.len();
        while i > 0 {
            i -= 1;
            paint_drops[i].x += paint_drops[i].vx * dt;
            paint_drops[i].y += paint_drops[i].vy * dt;
            paint_drops[i].vz -= 680.0 * dt;
            paint_drops[i].z += paint_drops[i].vz * dt;
            if paint_drops[i].z <= 0.0 {
                paint_splats.push(PaintSplat { x: paint_drops[i].x, y: paint_drops[i].y, r: paint_drops[i].r * 1.9, col: paint_drops[i].col });
                if paint_splats.len() > 2500 { paint_splats.remove(0); }
                paint_drops.swap_remove(i);
            }
        }

        // Update Arsenal & Flamethrower swirling fire/smoke particles + apply Flamethrower burn damage!
        let mut i = swirl_smokes.len();
        while i > 0 {
            i -= 1;
            swirl_smokes[i].t += dt / swirl_smokes[i].dur;
            if swirl_smokes[i].t >= 1.0 { swirl_smokes.swap_remove(i); continue; }
            let t = swirl_smokes[i].t;
            let curl = swirl_smokes[i].turn_rate * (1.0 - t * 0.45)
                + (swirl_smokes[i].wobble_phase + t * swirl_smokes[i].wobble_freq).sin() * swirl_smokes[i].wobble_amp;
            swirl_smokes[i].ang += curl * dt;
            swirl_smokes[i].spd *= 0.24_f32.powf(dt);
            let a = swirl_smokes[i].ang;
            let spd = swirl_smokes[i].spd;
            swirl_smokes[i].x += a.cos() * spd * dt;
            swirl_smokes[i].y += a.sin() * spd * dt;
            swirl_smokes[i].sample_acc += dt;
            if swirl_smokes[i].sample_acc >= 0.022 {
                swirl_smokes[i].sample_acc = 0.0;
                let p = vec2(swirl_smokes[i].x, swirl_smokes[i].y);
                swirl_smokes[i].trail.push(p);
                if swirl_smokes[i].trail.len() > 10 { swirl_smokes[i].trail.remove(0); }
            }
            if let Some(steam) = swirl_smokes[i].team {
                if swirl_smokes[i].dmg > 0.0 && t < 0.65 {
                    let sx = swirl_smokes[i].x; let sy = swirl_smokes[i].y; let sr = swirl_smokes[i].r;
                    let cx0 = (sx / CELL_SIZE).floor() as i32;
                    let cy0 = ((sy + 22.0) / CELL_SIZE).floor() as i32;
                    for dy_c in -2..=2 {
                        for dx_c in -2..=2 {
                            let mut cur = grid.head[SpatialGrid::hash(cx0 + dx_c, cy0 + dy_c)];
                            while cur != -1 {
                                let j = cur as usize;
                                cur = grid.next[j];
                                if guys[j].alive && guys[j].team != steam && !swirl_smokes[i].hit_ids.contains(&guys[j].id) {
                                    let is_g = guys[j].ut == UnitType::Giant;
                                    let hit_r = (if is_g { 56.0 } else { 19.0 }) + sr * 0.8;
                                    let hcy = guys[j].y - if is_g { 95.0 } else { 22.0 };
                                    if (guys[j].x - sx).hypot(hcy - sy) < hit_r {
                                        swirl_smokes[i].hit_ids.push(guys[j].id);
                                        let fm = if guys[j].ut == UnitType::Shield { 0.45 } else { 1.0 };
                                        guys[j].hp -= swirl_smokes[i].dmg * fm;
                                        guys[j].hit_flash = 1.0;
                                        guys[j].slow_t = guys[j].slow_t.max(1.4);
                                        let kbm = if is_g { 0.05 } else { 0.45 };
                                        guys[j].vx += a.cos() * 70.0 * kbm;
                                        guys[j].vy += a.sin() * 55.0 * kbm;
                                        if guys[j].hp <= 0.0 {
                                            if steam == Team::Zombie { infect_into_zombie(&mut guys[j]); }
                                            else { guys[j].alive = false; }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Any dead Bomber or Arsenal explodes (Bomber = paint blast, Arsenal = bigger zero-G swirling smoke explosion!)
        let mut pending_booms: Vec<(f32, f32, Team, bool)> = Vec::new();
        for g in &mut guys {
            if !g.alive && (g.ut == UnitType::Bomber || g.ut == UnitType::Arsenal) && !g.exploded {
                g.exploded = true;
                pending_booms.push((g.x, g.y, g.team, g.ut == UnitType::Arsenal));
            }
        }
        while let Some((bx, by, bteam, is_arsenal)) = pending_booms.pop() {
            let aoe_r = if is_arsenal { 148.0 } else { 172.0 };
            if is_arsenal {
                shockwaves.push(Shockwave { x: bx, y: by, max_r: 158.0, t: 0.0, dur: 0.44, col: Color::from_rgba(249, 115, 22, 255) });
                screen_shake = (screen_shake + 8.5).min(14.0);
                for k in 0..42 {
                    let ang = (k as f32 / 42.0) * std::f32::consts::TAU + rand::gen_range(-0.22, 0.22);
                    let spd = rand::gen_range(85.0, 330.0);
                    let sx = bx + rand::gen_range(-7.0, 7.0);
                    let sy = by - 18.0 + rand::gen_range(-7.0, 7.0);
                    let td = if rand::gen_range(0, 2) == 0 { 1.0 } else { -1.0 };
                    swirl_smokes.push(SwirlSmoke {
                        x: sx,
                        y: sy,
                        ang,
                        spd,
                        turn_rate: td * rand::gen_range(3.2, 8.0),
                        wobble_phase: rand::gen_range(0.0, std::f32::consts::TAU),
                        wobble_freq: rand::gen_range(7.0, 14.0),
                        wobble_amp: rand::gen_range(2.2, 5.2),
                        r: rand::gen_range(6.2, 13.4),
                        t: 0.0,
                        dur: rand::gen_range(0.85, 1.40),
                        trail: vec![vec2(sx, sy)],
                        sample_acc: 0.0,
                        team: None,
                        dmg: 0.0,
                        hit_ids: Vec::new(),
                    });
                }
            } else {
                let col = team_color(bteam);
                shockwaves.push(Shockwave { x: bx, y: by, max_r: 165.0, t: 0.0, dur: 0.36, col });
                paint_splats.push(PaintSplat { x: bx, y: by, r: 28.0, col });
                screen_shake = (screen_shake + 7.5).min(14.0);
                for _ in 0..32 {
                    let ang = rand::gen_range(0.0, std::f32::consts::TAU);
                    let spd = rand::gen_range(55.0, 305.0);
                    paint_drops.push(PaintDrop { x: bx, y: by, z: 12.0, vx: ang.cos() * spd, vy: ang.sin() * spd * 0.72, vz: rand::gen_range(160.0, 380.0), r: rand::gen_range(3.5, 7.8), col });
                }
            }
            for r in &mut rockets {
                if (r.x - bx).hypot(r.y - by) <= aoe_r + 12.0 { r.life = 0.0; }
            }
            for g in &mut guys {
                if !g.alive || g.team == bteam { continue; }
                let ddx = g.x - bx; let ddy = g.y - by;
                let dd = ddx.hypot(ddy);
                if dd <= aoe_r {
                    let fall = (1.0 - dd / aoe_r).max(0.38);
                    let inv = 1.0 / dd.max(0.001);
                    let dmg = if is_arsenal { rand::gen_range(80.0, 108.0) } else { rand::gen_range(170.0, 220.0) };
                    g.hp -= dmg * fall;
                    g.hit_flash = 1.0;
                    g.vx += ddx * inv * 520.0 * fall;
                    g.vy += ddy * inv * 390.0 * fall;
                    if g.hp <= 0.0 {
                        if bteam == Team::Zombie && g.ut != UnitType::Bomber && g.ut != UnitType::Arsenal {
                            infect_into_zombie(g);
                        } else {
                            g.alive = false;
                            if (g.ut == UnitType::Bomber || g.ut == UnitType::Arsenal) && !g.exploded {
                                g.exploded = true;
                                pending_booms.push((g.x, g.y, g.team, g.ut == UnitType::Arsenal));
                            }
                        }
                    }
                }
            }
        }

        // Remove dead guys
        guys.retain(|g| g.alive);

        // Native Rust zero-GC spatial-hash separation (2 firm passes!)
        grid.rebuild(&guys);
        let n_alive = guys.len();
        for _ in 0..2 {
            for i in 0..n_alive {
                let ra = if guys[i].ut == UnitType::Giant { 38.0 } else if guys[i].ut == UnitType::Hobbit { 10.0 } else { 12.0 };
                let cx0 = (guys[i].x / CELL_SIZE).floor() as i32;
                let cy0 = (guys[i].y / CELL_SIZE).floor() as i32;
                let mut checks = 0;
                'sep: for dy_c in -1..=1 {
                    for dx_c in -1..=1 {
                        let mut cur = grid.head[SpatialGrid::hash(cx0 + dx_c, cy0 + dy_c)];
                        while cur != -1 {
                            let j = cur as usize;
                            cur = grid.next[j];
                            if j <= i { continue; }
                            let rb = if guys[j].ut == UnitType::Giant { 38.0 } else if guys[j].ut == UnitType::Hobbit { 10.0 } else { 12.0 };
                            let min_d = ra + rb;
                            let dx = guys[j].x - guys[i].x;
                            let dy = (guys[j].y - guys[i].y) * 1.3;
                            let d2 = dx * dx + dy * dy;
                            if d2 < min_d * min_d {
                                let (ux, uy, d) = if d2 > 0.0001 {
                                    let dist = d2.sqrt();
                                    (dx / dist, dy / dist, dist)
                                } else {
                                    let ang = (i as f32 * 1.618 + j as f32) % std::f32::consts::TAU;
                                    (ang.cos(), ang.sin(), 0.0)
                                };
                                let ov = (min_d - d) * 0.56;
                                guys[i].x -= ux * ov;
                                guys[i].y -= uy * ov / 1.3;
                                guys[j].x += ux * ov;
                                guys[j].y += uy * ov / 1.3;
                            }
                            checks += 1;
                            if checks >= 16 { break 'sep; }
                        }
                    }
                }
            }
        }

        // --- RENDER ---
        clear_background(Color::from_rgba(230, 213, 184, 255)); // Warm tan arena!

        let sx = if screen_shake > 0.0 { rand::gen_range(-screen_shake, screen_shake) } else { 0.0 };
        let sy = if screen_shake > 0.0 { rand::gen_range(-screen_shake, screen_shake) } else { 0.0 };
        // Fix upright Y-down Macroquad camera (positive zoom.y = +Y downward, NOT upside down!)
        set_camera(&Camera2D {
            target: vec2(cam_x + sx, cam_y + sy),
            zoom: vec2(2.0 * cam_zoom / sw, 2.0 * cam_zoom / sh),
            ..Default::default()
        });

        // Center dividing line
        draw_line(0.0, cam_y - 2000.0, 0.0, cam_y + 2000.0, 2.5 / cam_zoom, Color::from_rgba(15, 23, 42, 65));

        // Paint splatters on tan floor
        for sp in &paint_splats {
            draw_ellipse(sp.x, sp.y, sp.r, sp.r * 0.66, 0.0, sp.col);
        }

        // Stuck arrows (25% buried + tiny 90%-transparent implant circle)
        for sa in &stuck_arrows {
            draw_ellipse(sa.x, sa.y, 4.2, 2.2, 0.0, Color::from_rgba(20, 18, 15, 26));
            draw_line(sa.x, sa.y, sa.x - sa.ang.cos() * 11.2, sa.y - sa.ang.sin() * 11.2, 2.4, sa.col);
        }

        // Shockwaves
        let mut i = shockwaves.len();
        while i > 0 {
            i -= 1;
            shockwaves[i].t += dt / shockwaves[i].dur;
            if shockwaves[i].t >= 1.0 { shockwaves.swap_remove(i); continue; }
            let t = shockwaves[i].t;
            let rad = 18.0 + (1.0 - (1.0 - t).powi(3)) * (shockwaves[i].max_r - 18.0);
            let mut c = shockwaves[i].col;
            c.a = 0.68 * (1.0 - t);
            draw_ellipse_lines(shockwaves[i].x, shockwaves[i].y, rad, rad * 0.62, 0.0, 5.5, c);
        }

        // Giant-sized dust clouds & puffs!
        let mut i = puffs.len();
        while i > 0 {
            i -= 1;
            puffs[i].t += dt / puffs[i].dur;
            if puffs[i].t >= 1.0 { puffs.swap_remove(i); continue; }
            puffs[i].x += puffs[i].vx * dt;
            puffs[i].y += puffs[i].vy * dt;
            puffs[i].vx *= 0.90;
            puffs[i].vy *= 0.90;
            let mut c = puffs[i].col;
            c.a *= 1.0 - puffs[i].t;
            let r = puffs[i].r * (0.7 + puffs[i].t * 0.85);
            draw_circle(puffs[i].x, puffs[i].y, r, c);
        }

        // Y-sort & draw guys
        guys.sort_unstable_by(|a, b| a.y.total_cmp(&b.y));
        for g in &guys {
            draw_guy(g);
        }

        // Flying arrows (velocity-stretched)
        for a in &arrows {
            let vy = a.vy - a.vz;
            let spd = a.vx.hypot(vy);
            let ang = vy.atan2(a.vx);
            let hl = 4.5 + (spd * 0.019).min(18.0);
            draw_line(a.x - ang.cos() * hl, a.y - a.z - ang.sin() * hl, a.x + ang.cos() * hl, a.y - a.z + ang.sin() * hl, 2.6, a.col);
        }

        // Flying bullets
        for b in &bullets {
            let ang = b.vy.atan2(b.vx);
            let tail = if b.is_sniper { 42.0 } else { 16.0 };
            draw_line(b.x - ang.cos() * tail, b.y - ang.sin() * tail, b.x + ang.cos() * 5.0, b.y + ang.sin() * 5.0, if b.is_sniper { 4.2 } else { 3.2 }, Color::from_rgba(250, 204, 21, 255));
        }

        // Flying rockets
        for r in &rockets {
            let ang = r.vy.atan2(r.vx);
            draw_line(r.x - ang.cos() * 14.0, r.y - ang.sin() * 14.0, r.x + ang.cos() * 4.0, r.y + ang.sin() * 4.0, 5.0, BLACK);
            draw_circle(r.x + ang.cos() * 8.0, r.y + ang.sin() * 8.0, 5.0, Color::from_rgba(63, 125, 58, 255));
        }

        // Flying grey Jericho cluster missiles (scaled by stage: 1 big -> 2 -> 4 -> 8 tiny!)
        for m in &jerichos {
            let cur = vec2(m.x, m.y - m.z);
            let sc = m.size_scale;
            let npts = m.trail.len();
            for k in 0..npts {
                let p0 = m.trail[k];
                let p1 = if k + 1 < npts { m.trail[k + 1] } else { cur };
                let frac = (k + 1) as f32 / (npts as f32);
                draw_line(p0.x, p0.y, p1.x, p1.y, (0.8 + frac * 1.8) * sc.max(0.75), Color::from_rgba(185, 192, 202, (frac * 144.0) as u8));
            }
            let cx = m.ang.cos(); let sy = m.ang.sin();
            draw_line(cur.x - cx * 5.2 * sc, cur.y - sy * 5.2 * sc, cur.x + cx * 1.4 * sc, cur.y + sy * 1.4 * sc, 2.4 * sc, Color::from_rgba(51, 65, 85, 255));
            draw_circle(cur.x + cx * 3.4 * sc, cur.y + sy * 3.4 * sc, 2.3 * sc, Color::from_rgba(148, 163, 184, 255));
            draw_circle(cur.x - cx * 6.0 * sc, cur.y - sy * 6.0 * sc, 1.5 * sc, Color::from_rgba(251, 146, 60, 255));
        }

        // Flying 1-color stretched paint drops
        for d in &paint_drops {
            let vy = d.vy - d.vz;
            let spd = d.vx.hypot(vy);
            let ang = vy.atan2(d.vx);
            let tail = d.r * (1.3 + (spd * 0.012).min(5.2));
            draw_circle(d.x, d.y - d.z, d.r, d.col);
            draw_line(d.x, d.y - d.z, d.x - ang.cos() * tail, d.y - d.z - ang.sin() * tail, d.r * 1.2, d.col);
        }

        // Render Arsenal & Flamethrower zero-gravity swirling fire/smoke (red -> orange -> yellow -> grey -> fadeout, curved ribbon tails!)
        for s in &swirl_smokes {
            let t = s.t;
            let (cr, cg, cb, ca) = if t < 0.22 {
                let u = t / 0.22;
                (239.0 + 10.0 * u, 45.0 + 70.0 * u, 35.0 - 13.0 * u, 0.92)
            } else if t < 0.46 {
                let u = (t - 0.22) / 0.24;
                (249.0 + 1.0 * u, 115.0 + 89.0 * u, 22.0 - 1.0 * u, 0.92)
            } else if t < 0.72 {
                let u = (t - 0.46) / 0.26;
                (250.0 - 122.0 * u, 204.0 - 72.0 * u, 21.0 + 119.0 * u, 0.92)
            } else {
                let u = (t - 0.72) / 0.28;
                (122.0, 126.0, 134.0, (1.0 - u).max(0.0) * 0.92)
            };
            let col = Color::from_rgba(cr as u8, cg as u8, cb as u8, (ca * 255.0) as u8);
            let rad = s.r * (0.85 + t * 0.75);
            let npts = s.trail.len();
            let cur_pos = vec2(s.x, s.y);
            for k in 0..npts {
                let p0 = s.trail[k];
                let p1 = if k + 1 < npts { s.trail[k + 1] } else { cur_pos };
                let frac = (k + 1) as f32 / (npts as f32);
                draw_line(p0.x, p0.y, p1.x, p1.y, rad * 1.85 * frac.powf(0.85), col);
            }
            draw_circle(cur_pos.x, cur_pos.y, rad, col);
        }

        // Savage close-up knife slash arcs!
        let mut i = slashes.len();
        while i > 0 {
            i -= 1;
            slashes[i].t += dt / slashes[i].dur;
            if slashes[i].t >= 1.0 { slashes.swap_remove(i); continue; }
            let t = slashes[i].t;
            let mut c = slashes[i].col;
            c.a = 1.0 - t;
            let rad = 18.0 + t * 8.0;
            let a0 = slashes[i].ang - 0.95;
            let a1 = slashes[i].ang + 0.95;
            let p0 = vec2(slashes[i].x + a0.cos() * rad, slashes[i].y + a0.sin() * rad);
            let p1 = vec2(slashes[i].x + slashes[i].ang.cos() * (rad + 8.0), slashes[i].y + slashes[i].ang.sin() * (rad + 8.0));
            let p2 = vec2(slashes[i].x + a1.cos() * rad, slashes[i].y + a1.sin() * rad);
            draw_quad_curve(p0, p1, p2, 4.0 * (1.0 - t * 0.5), c);
        }

        // Brush preview circle
        if brush_size > 24.0 && mpos.y > 52.0 {
            let bc = if active_unit == UnitType::Zombie { team_color(Team::Zombie) } else if world_mouse.x < 0.0 { team_color(Team::Blue) } else { team_color(Team::Red) };
            draw_circle_lines(world_mouse.x, world_mouse.y, brush_size, 2.0 / cam_zoom, bc);
        }

        // --- SCREEN-SPACE HUD ---
        set_default_camera();
        draw_rectangle(0.0, 0.0, sw, 46.0, Color::from_rgba(255, 255, 255, 236));
        let mut bx = 8.0;
        for u in UnitType::all() {
            let active = active_unit == u;
            let bw = 49.0;
            if active {
                draw_rectangle(bx, 7.0, bw, 32.0, Color::from_rgba(20, 22, 26, 255));
            }
            if is_mouse_button_pressed(MouseButton::Left) && mpos.x >= bx && mpos.x <= bx + bw && mpos.y >= 7.0 && mpos.y <= 39.0 {
                active_unit = u;
            }
            draw_text(u.label(), bx + 2.0, 27.0, 12.5, if active { WHITE } else { Color::from_rgba(40, 46, 56, 255) });
            bx += bw + 1.8;
        }

        let status = format!(
            "B:{} R:{} Z:{} | Brush:{:.0} | {} | {} FPS",
            blue_list.len(),
            red_list.len(),
            zombie_list.len(),
            brush_size,
            if battle_active { "FIGHT (Space:Reset)" } else { "SETUP (Space:Fight)" },
            get_fps()
        );
        draw_text(&status, bx + 10.0, 27.0, 16.5, Color::from_rgba(20, 22, 26, 255));

        next_frame().await;
    }
}
