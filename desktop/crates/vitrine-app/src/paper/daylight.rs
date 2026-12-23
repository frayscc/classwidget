//! Three original, time-of-day scenes. Shared sun track lies in the teaching
//! desktop's open area (roughly 15–55% of screen width, outside the two rails).
use super::landscape::{Rgb, hash, mix, noise, rgb, terrain};
use std::f32::consts::PI;

#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Day {
    /// 0 sunrise, 1 sunset, 2 next sunrise.
    phase: f32,
    /// Signed distance to the nearer solar event, positive in daylight.
    light: f32,
}
impl Day {
    pub fn local(minutes: f64) -> Self {
        Self::at(minutes, 720., 360.)
    }

    // NOAA fractional-year approximation, refraction-inclusive zenith of 90.833°.
    // https://gml.noaa.gov/grad/solcalc/solareqns.PDF
    // Use UTC rather than the host offset, so a misconfigured workstation
    // timezone cannot shift sunrise at the selected city.
    pub fn solar(
        ordinal0: u32,
        length: u32,
        utc_minutes: f64,
        latitude: f64,
        longitude: f64,
    ) -> Self {
        let (noon, ha, _) = solar_geometry(ordinal0, length, utc_minutes, latitude, longitude);
        if ha.abs() >= 1. {
            return Self::local(if ha > 0. { 0. } else { 720. });
        }
        Self::at(utc_minutes, noon, 4. * ha.acos().to_degrees())
    }
}
pub(super) fn solar_geometry(
    ordinal0: u32,
    length: u32,
    utc_minutes: f64,
    latitude: f64,
    longitude: f64,
) -> (f64, f64, f64) {
    let a = std::f64::consts::TAU * (ordinal0 as f64 + utc_minutes / 1440. - 0.5) / length as f64;
    let (s, c) = a.sin_cos();
    let (s2, c2) = (2. * a).sin_cos();
    let (s3, c3) = (3. * a).sin_cos();
    let eq = 229.18 * (0.000075 + 0.001868 * c - 0.032077 * s - 0.014615 * c2 - 0.040849 * s2);
    let decl = 0.006918 - 0.399912 * c + 0.070257 * s - 0.006758 * c2 + 0.000907 * s2
        - 0.002697 * c3
        + 0.00148 * s3;
    let (sin_lat, cos_lat) = latitude.to_radians().sin_cos();
    let ha = (90.833_f64.to_radians().cos() - sin_lat * decl.sin()) / (cos_lat * decl.cos());
    (720. - 4. * longitude - eq, ha, decl)
}
impl Day {
    fn at(minutes: f64, noon: f64, half: f64) -> Self {
        let t = (minutes - noon + 720.).rem_euclid(1440.) - 720.;
        let phase = if t.abs() < half {
            0.5 + 0.5 * t / half
        } else {
            (1.5 + (t - 720. * t.signum()) / (1440. - 2. * half)).rem_euclid(2.)
        };
        Self {
            phase: phase as f32,
            light: (half - t.abs()) as f32,
        }
    }
}

// Keep the actual sky inside the cutout. Both edges get one pixel of coverage.
pub(super) fn crescent(dx: f32, dy: f32, radius: f32, height: u32) -> f32 {
    let inner = ((dx - radius * 0.43).powi(2) + (dy + radius * 0.33).powi(2)).sqrt();
    let edge = (radius - (dx * dx + dy * dy).sqrt()).min(inner - radius * 0.93);
    (edge * height as f32 + 0.5).clamp(0., 1.)
}

fn ease(x: f32) -> f32 {
    let x = x.clamp(0., 1.);
    x * x * (3. - 2. * x)
}

// Zenith, lower sky, horizon, far terrain, hills, shore, near, rim light.
const MIDNIGHT: [[u32; 8]; 3] = [
    [
        0x0b1339, 0x303f77, 0x747ba3, 0x434b7b, 0x303a69, 0x162852, 0x091834, 0xfff3dc,
    ],
    [
        0x081937, 0x1c455d, 0x6d9f9a, 0x38607a, 0x234560, 0x102942, 0x081a2b, 0xe2fbff,
    ],
    [
        0x180f39, 0x4e407d, 0xa182ac, 0x69578b, 0x493e68, 0x262551, 0x121433, 0xffeddb,
    ],
];
const NOON: [[u32; 8]; 3] = [
    [
        0x458bc1, 0x97dbea, 0xfff7dc, 0x99bbbe, 0x5993a6, 0x296780, 0x103e5d, 0xfffef0,
    ],
    [
        0x4c93be, 0xaae0db, 0xfff4ce, 0x85b2b0, 0x589791, 0x216a6f, 0x133e4c, 0xfffbcf,
    ],
    [
        0x598ac9, 0xa2cfee, 0xfff8e0, 0xb4c6a4, 0x82b482, 0x478779, 0x235969, 0xfff9de,
    ],
];
const BLUE: [u32; 8] = [
    0x292552, 0x936f9d, 0xffaf80, 0x856c93, 0x645685, 0x353966, 0x191d42, 0xffeab9,
];
const RISE: [u32; 8] = [
    0x706fa0, 0xf1acaa, 0xffe0a0, 0xcc9097, 0x996f86, 0x565077, 0x2a2e50, 0xfff8d2,
];
const SET: [u32; 8] = [
    0x50407d, 0xe67677, 0xffbd70, 0xc56e70, 0x924965, 0x4f335c, 0x211f42, 0xfff1bc,
];
const GOLD: [u32; 8] = [
    0x6490c1, 0xfcbea1, 0xffeaaf, 0xdbaf99, 0xb9857d, 0x705a77, 0x383459, 0xfff8d8,
];
fn palette(id: usize, day: Day) -> [Rgb; 8] {
    let edge = if day.phase > 0.5 && day.phase < 1.5 {
        SET
    } else {
        RISE
    };
    let mut c = MIDNIGHT[id].map(rgb);
    for (start, end, key) in [
        (-78., -29., BLUE),
        (-29., 4., edge),
        (4., 55., GOLD),
        (55., 152., NOON[id]),
    ] {
        let t = ease((day.light - start) / (end - start));
        for (dst, hex) in c.iter_mut().zip(key) {
            *dst = mix(*dst, rgb(hex), t);
        }
    }
    c
}

// Distant coastline, folded pine valley, or grassland with a wind farm.
// The high points frame the subject; the horizon stays low between the rails.
fn profile(id: usize, x: f32) -> [f32; 5] {
    let edge = (x - 0.35).abs().min(0.39);
    let n = |offset: f32| terrain(x + offset);
    match id {
        0 => [
            0.62 - edge * 0.15 + n(2.5) * 0.56,
            0.68 - edge * 0.25 + n(7.1) * 0.63,
            0.77 - edge * 0.42 + n(6.2) * 0.69,
            0.97 - edge * 0.52 + n(5.5) * 0.50,
            1.14 - edge * 0.75 + n(0.9) * 0.65,
        ],
        1 => [
            0.49 - edge * 0.45 + n(0.9) * 1.28 - (0.17 - (x - 0.345).abs() * 1.6).max(0.),
            0.65 - edge * 0.56 + n(5.35) * 0.95,
            0.79 - edge * 0.77 + n(8.4),
            0.95 - edge * 0.88 + n(9.) * 0.81,
            1.02 - edge * 0.70 + n(2.9) * 0.61,
        ],
        _ => [
            0.58 - 0.07 * (x * 14. - 0.5).cos() + 0.14 * n(2.4),
            0.64 + 0.07 * (x * 12. - 3.).cos() + 0.08 * n(1.3),
            0.75 + 0.08 * (x * 11. - 5.2).cos(),
            0.87 + 0.09 * (x * 9. - 0.5).cos(),
            0.97 - 0.09 * (x * 11. - 0.6).cos(),
        ],
    }
}

pub fn render(id: usize, day: Day, w: u32, h: u32) -> Vec<u8> {
    let c = palette(id, day);
    let aspect = w as f32 / h as f32;
    let night = ease(-day.light / 55.);
    let daylight = ease(day.light / 95.);
    let mut out = Vec::with_capacity(w as usize * h as usize * 4);
    let cols: Vec<_> = (0..w)
        .map(|i| {
            let x = i as f32 / w as f32;
            let z = profile(id, x);
            let drift = noise(x * 6.) * 0.015 + noise(x * 17.) * 0.002;
            let snow =
                0.411 + noise(x * 30.) * 0.06 + noise(x * 111.) * 0.028 + noise(x * 377.) * 0.009;
            (x, z, drift, snow)
        })
        .collect();
    let t = if day.phase > 1.5 {
        0.
    } else {
        day.phase.min(1.)
    };
    let sun_x = 0.221 + 0.258 * t;
    let sun_y = [0.59, 0.414, 0.56][id] - (PI * t).sin() * [0.435, 0.297, 0.423][id]
        + (-day.light / 190.).max(0.);
    let mt = (day.phase - 1.).max(0.);
    let moon_x = 0.242 + 0.213 * mt;
    let moon_y = 0.546 - 0.373 * (PI * mt).sin();
    let blend = ease((-day.light - 13.) / 17.);
    let sx = sun_x + (moon_x - sun_x) * blend;
    let sy = sun_y + (moon_y - sun_y) * blend;
    let radius = (0.052 - 0.018 * daylight - 0.014 * night) * aspect.min(1.);
    let strength = if day.light >= 0. {
        1.
    } else {
        1. - ease(-day.light / 13.) + ease((-day.light - 30.) / 40.)
    };
    // The sun is fully below the horizon before moonlight appears.
    let moonlit = day.light < -30.;
    let disc = if moonlit { rgb(0xe6f4ff) } else { c[7] };
    let lake = 0.614;
    for j in 0..h {
        let y = j as f32 / h as f32;
        let line = hash(j * 1171);
        let sky = mix(
            mix(c[0], c[1], ease(y * 2.35)),
            c[2],
            ease((y - 0.22) * 2.58),
        );
        let depth = ((y - lake) / (1. - lake)).max(0.);
        let shift = (line - 0.5) * (0.003 + 0.027 * depth);
        let shimmer = ease((line - 0.53) * 2.13) * (0.91 - 0.49 * depth);
        for (i, &(x, z, drift, snow)) in cols.iter().enumerate() {
            let dx = (x - sx) * aspect;
            let r2 = dx * dx + (y - sy).powi(2);
            let warmth = 1. / (1. + dx * dx * 16.);
            let glow = (1. - 0.57 * night) * (1. - 0.52 * daylight);
            let mut col = mix(
                sky,
                c[7],
                glow * (0.6 / (1. + 13. * r2) + 0.42 / (1. + 220. * r2)),
            );
            // Thin ribbons of light high over the hills.
            let v = y - drift + 0.06 * (x - 0.25);
            for (level, left, width, height) in [
                (0.185, 0.12, 0.152, 0.009),
                (0.25, 0.46, 0.21, 0.008),
                (0.27, 0.52, 0.236, 0.004),
                (0.358, 0.19, 0.151, 0.005),
            ] {
                let haze = 1. - ((x - left) / width).powi(2) - ((v - level) / height).powi(2);
                if haze > 0. {
                    col = mix(col, c[7], haze * 0.34 * (1. - night));
                }
            }
            if r2 < radius * radius + 0.001 {
                let coverage = if moonlit {
                    crescent(dx, y - sy, radius, h)
                } else {
                    (radius - r2.sqrt()) * h as f32 + 0.5
                };
                col = mix(col, disc, strength * coverage);
            }
            if id == 0 && y >= lake {
                let water = mix(c[1], c[2], 0.83 - 0.95 * depth);
                col = mix(water, c[5], 0.16 + 0.57 * depth + shift);
                for k in 0..3 {
                    if lake - (y - lake) * 1.35 + shift > z[k] {
                        col = mix(col, c[k + 2], 0.20 + k as f32 * 0.09);
                    }
                }
                let d = (dx + shift * 2.) / (0.02 + depth * 0.115);
                col = mix(col, disc, (shimmer + 0.10) * strength / (1. + d * d));
                for k in 3..5 {
                    let dy = y - z[k];
                    if dy >= 0. {
                        col = mix(c[k + 2], c[6], 0.45 + dy * 3.);
                    }
                }
            } else {
                for k in 0..if id == 0 { 3 } else { 5 } {
                    let dy = y - z[k];
                    if dy < 0. {
                        continue;
                    }
                    let fg = if id == 1 && k == 0 && y < snow {
                        mix(c[3], c[7], 0.84 - night * 0.47)
                    } else {
                        c[(k + 3).min(6)]
                    };

                    let base = if k < 4 { c[k + 3] } else { c[6] };
                    let mut ridge = mix(fg, base, (dy * 1.6).min(0.2));
                    let mist = if id == 2 {
                        (0.18 - dy).max(0.)
                    } else {
                        dy.min(0.22)
                    };
                    ridge = mix(ridge, c[2], mist * (1.74 - k as f32 * 0.3));
                    if id == 2 {
                        ridge = mix(ridge, c[7], 0.19 / (1. + dy * 112.));
                    }
                    ridge = mix(ridge, c[2], warmth * glow * 0.22 * (1. - 0.25 * k as f32));
                    col = mix(col, ridge, dy * h as f32 + 0.4);
                }
            }
            let grain = (hash(j * w + i as u32) - 0.5) * 4.;
            out.extend_from_slice(&[
                (col[0] + grain) as u8,
                (col[1] + grain) as u8,
                (col[2] + grain) as u8,
                255,
            ]);
        }
    }
    let mut canvas = Canvas {
        rgba: &mut out,
        w,
        h,
        aspect,
    };
    if night > 0. {
        for i in 0..300 {
            let x = hash(9 * i);
            let y = hash(9 * i + 1) * 0.43;
            if y > profile(id, x)[0]
                || ((x - moon_x) * aspect).powi(2) + (y - moon_y).powi(2) < 0.0015
            {
                continue;
            }
            let r = 0.0004 + hash(9 * i + 2).powi(4) * 0.0013;
            let a = night * (0.32 + hash(9 * i + 4) * 0.62) * (1. - y * 1.8);
            canvas.dot(x, y, r, c[7], a);
            if i % 21 == 1 {
                canvas.line(
                    (x - r * 2. / aspect, y),
                    (x + r * 2. / aspect, y),
                    r * 0.4,
                    c[7],
                    a,
                );
                canvas.line((x, y - 3. * r), (x, y + 3. * r), r * 0.4, c[7], a);
            }
        }
    }
    match id {
        0 => canvas.sail(&c, night),
        1 => canvas.forest(&c),
        _ => canvas.turbines(&c, night),
    }
    out
}

type Point = (f32, f32);
struct Canvas<'a> {
    rgba: &'a mut [u8],
    w: u32,
    h: u32,
    aspect: f32,
}
impl Canvas<'_> {
    fn pixel(&mut self, x: i32, y: i32, c: Rgb, alpha: f32) {
        if x < 0 || y < 0 || x >= self.w as i32 || y >= self.h as i32 {
            return;
        }
        let index = 4 * ((y as usize) * (self.w as usize) + x as usize);
        for (v, n) in self.rgba[index..index + 3].iter_mut().zip(c) {
            let base = *v as f32;
            *v = (base + (n - base) * alpha.clamp(0., 1.)) as u8;
        }
    }
    fn dot(&mut self, x: f32, y: f32, r: f32, c: Rgb, alpha: f32) {
        let x = x * self.w as f32;
        let y = y * self.h as f32;
        let r = r * self.h as f32;
        for j in (y - r).floor() as i32..=(y + r).ceil() as i32 {
            for i in (x - r).floor() as i32..=(x + r).ceil() as i32 {
                let d = ((i as f32 - x).powi(2) + (j as f32 - y).powi(2)).sqrt();
                self.pixel(i, j, c, alpha * (r + 0.5 - d).clamp(0., 1.));
            }
        }
    }
    fn line(&mut self, a: Point, b: Point, r: f32, c: Rgb, opacity: f32) {
        let n = (((b.0 - a.0).abs() * self.aspect).max((b.1 - a.1).abs()) * self.h as f32)
            .ceil()
            .max(1.) as usize;
        for j in 0..=n {
            let u = j as f32 / n as f32;
            self.dot(a.0 + (b.0 - a.0) * u, a.1 + (b.1 - a.1) * u, r, c, opacity);
        }
    }
    fn triangle(&mut self, a: Point, b: Point, c: Point, color: Rgb) {
        let scale = |(x, y): Point| (x * self.w as f32, y * self.h as f32);
        let [a, b, c] = [a, b, c].map(scale);
        for j in a.1.min(b.1).min(c.1).floor() as i32..=a.1.max(b.1).max(c.1).ceil() as i32 {
            let y = j as f32;
            let mut left = f32::MAX;
            let mut right = f32::MIN;
            for (p, q) in [(a, b), (b, c), (c, a)] {
                if y >= p.1.min(q.1) && y < p.1.max(q.1) {
                    let x = p.0 + (q.0 - p.0) * (y - p.1) / (q.1 - p.1);
                    left = left.min(x);
                    right = right.max(x);
                }
            }
            if right > left {
                for i in left.floor() as i32..=right.ceil() as i32 {
                    self.pixel(
                        i,
                        j,
                        color,
                        (i as f32 + 0.5 - left).min(right + 0.5 - i as f32),
                    );
                }
            }
        }
    }
    fn sail(&mut self, c: &[Rgb; 8], night: f32) {
        let x = 0.315;
        let y = 0.723;
        let a = self.aspect.recip().min(1.);
        let fabric = mix(c[7], c[3], night * 0.44);
        let far = mix(fabric, c[3], 0.34);
        let local = |dx: f32, dy: f32| (x + dx * a, y + dy);
        for j in 0..24 {
            let d = j as f32 * 0.0038;
            let drift = hash(43 * j) * 0.019 - 0.009;
            let width = 0.028 - 0.23 * d;
            self.line(
                local(drift - width, d),
                local(drift + width, d),
                0.0008,
                if j < 4 { c[6] } else { fabric },
                0.4 - d * 3.,
            );
        }
        self.triangle(
            local(-0.038, -0.012),
            local(0.032, -0.012),
            local(0.022, 0.),
            c[6],
        );
        self.triangle(
            local(-0.038, -0.012),
            local(-0.021, 0.),
            local(0.022, 0.),
            c[6],
        );
        self.line(local(0., -0.113), local(0., -0.011), 0.001, c[6], 1.);
        self.triangle(
            local(0.002, -0.107),
            local(0.002, -0.018),
            local(0.027, -0.019),
            fabric,
        );
        self.triangle(
            local(-0.002, -0.098),
            local(-0.002, -0.019),
            local(-0.033, -0.019),
            far,
        );
        self.triangle(
            local(-0.002, -0.098),
            local(-0.033, -0.019),
            local(-0.026, -0.055),
            fabric,
        );
        self.line(local(-0.034, -0.013), local(0.032, -0.013), 0.001, c[7], 1.);
        self.dot(x, y - 0.013, 0.0028, c[7], night);
    }
    fn forest(&mut self, c: &[Rgb; 8]) {
        let a = self.aspect.recip();
        for layer in [3, 4] {
            for i in 0..330 {
                let x = (i as f32 + hash(i + 2)) / 330.;
                let k = profile(1, x)[layer];
                let h = (0.013 + hash(30 + i) * 0.081) * if layer == 3 { 0.45 } else { 1. };
                let tree = mix(c[6], c[5], hash(i + 71) * 0.33);
                for tier in 0..3 {
                    let u = tier as f32 * 0.22;
                    let w = (0.10 + u * 0.17) * h * a;
                    let b = k - (0.38 - u) * h;
                    self.triangle((x, k - (1. - u) * h), (x - w, b), (x + w, b), tree);
                }
            }
        }
        for (x, y, s) in [
            (0.233, 0.24, 1.),
            (0.266, 0.253, 0.68),
            (0.285, 0.226, 0.45),
        ] {
            for dir in [-1., 1.] {
                let wing = dir * a * s * 0.013;
                let mid = (x + wing * 0.5, y - 0.005 * s);
                self.line((x, y), mid, 0.001 * s, c[5], 0.88);
                self.line(mid, (x + wing, y - 0.006 * s), 0.0008 * s, c[5], 0.88);
            }
        }
    }
    fn turbines(&mut self, c: &[Rgb; 8], night: f32) {
        let a = self.aspect.recip();
        for (x, h, theta) in [
            (0.442, 0.053, 0.16),
            (0.398, 0.086, 0.88),
            (0.313, 0.149, 0.47),
        ] {
            let bottom = profile(2, x)[2] + 0.002;
            let y = bottom - h;
            let base = mix(c[7], c[4], 0.10 + night * 0.67);
            let shade = mix(base, c[5], 0.54);
            self.triangle(
                (x - 0.036 * a * h, bottom),
                (x + 0.036 * a * h, bottom),
                (x, y - h * 0.63),
                base,
            );
            self.triangle(
                (x, bottom),
                (x + 0.036 * a * h, bottom),
                (x, y - h * 0.63),
                shade,
            );
            for i in 0..3 {
                let (s, cs) = (theta + i as f32 * 2. * PI / 3.).sin_cos();
                let blade =
                    |r: f32, dx: f32| (x + (cs * r - s * dx) * a * h, y + (s * r + cs * dx) * h);
                self.triangle((x, y), blade(0.24, 0.044), blade(0.84, 0.), base);
                self.triangle((x, y), blade(0.18, -0.022), blade(0.84, 0.), shade);
            }
            self.dot(x, y, h * 0.044, shade, 1.);
            self.dot(x, y, h * 0.03, c[7], 1.);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn night_has_a_crescent_and_day_keeps_a_complete_sun() {
        assert_eq!(crescent(0., 0., 0.04, 1080), 0.);
        assert_eq!(crescent(-0.03, 0., 0.04, 1080), 1.);
        assert_eq!(crescent(0.03, 0., 0.04, 1080), 0.);
        for scene in 0..3 {
            let night = render(scene, Day::local(0.), 640, 360);
            let rgb = |x, y| &night[(y * 640 + x) * 4..(y * 640 + x) * 4 + 3];
            // The painter adds up to two levels of film grain. The visible limb
            // must be icy white and the exposed sky at its centre visibly darker.
            let rim = rgb(213_usize, 62_usize);
            assert!(
                rim.iter()
                    .zip([230, 244, 255])
                    .all(|(a, b)| a.abs_diff(b) <= 2)
            );
            assert!(rgb(223, 62)[0] + 40 < rim[0]);
            let noon = render(scene, Day::local(720.), 640, 360);
            let y = [56, 42, 49][scene];
            let offset = (y * 640 + 224) * 4;
            assert!(noon[offset] >= 240 && noon[offset + 1] >= 230);
        }
    }

    #[test]
    fn day_depends_on_city_and_season() {
        // Around equinox, 120° east is eight hours ahead of UTC.
        let east = Day::solar(79, 365, 22. * 60., 30., 120.);
        let sunset = Day::solar(79, 365, 10. * 60., 30., 120.);
        assert!(east.light.abs() < 15. && sunset.light.abs() < 15.);
        assert!(sunset.phase > 0.95 && sunset.phase < 1.05);
        assert!(Day::solar(79, 365, 22. * 60., 30., 90.).light < -90.);
        assert!(Day::solar(171, 365, 22. * 60., 40., 120.).light > 30.);
        assert!(Day::solar(355, 365, 22. * 60., 40., 120.).light < -30.);
        assert_eq!(Day::local(0.), Day::local(1440.));
        assert!(Day::solar(355, 365, 0., 90., 0.).phase.is_finite());
    }
}
