//! Original procedural backgrounds. Same painter for management thumbnails,
//! classroom surfaces and the cached image behind translucent widgets.
pub const NAMES: [&str; 9] = [
    "青岚", "桃映", "月港", "薄荷", "杏绒", "暮蓝", "汐帆", "雪峰", "风原",
];
// Zenith, horizon, distant paper, middle ridge, shore, foreground, accent light.
const COLORS: [[u32; 7]; 6] = [
    [
        0x7bacae, 0xf7efcf, 0x9db8ac, 0x649999, 0x3b757e, 0x183c4b, 0xfff5d2,
    ],
    [
        0xaeabc9, 0xffe1c2, 0xdaaa9b, 0xb77978, 0x835a69, 0x443952, 0xffedbc,
    ],
    [
        0x161e42, 0x8587ac, 0x545984, 0x323c6c, 0x1d2d54, 0x101c37, 0xffefcd,
    ],
    [
        0xa1c6b8, 0xf5f1d4, 0xc3ddc3, 0x8ac1ac, 0x5da599, 0x297d80, 0xfff3b6,
    ],
    [
        0xd9b0a5, 0xffebce, 0xfbd7b2, 0xf3b091, 0xcf7f70, 0x8d5365, 0xffedb7,
    ],
    [
        0x25254f, 0x7f89c4, 0x8988c8, 0x5865ae, 0x343f84, 0x1a204d, 0xe0baf1,
    ],
];
pub(super) type Rgb = [f32; 3];
pub(super) fn rgb(v: u32) -> Rgb {
    [(v >> 16) as f32, ((v >> 8) & 255) as f32, (v & 255) as f32]
}
pub(super) fn mix(a: Rgb, b: Rgb, k: f32) -> Rgb {
    let t = k.clamp(0., 1.);
    [
        a[0] + (b[0] - a[0]) * t,
        a[1] + (b[1] - a[1]) * t,
        a[2] + (b[2] - a[2]) * t,
    ]
}
pub(super) fn hash(mut i: u32) -> f32 {
    i ^= i >> 16;
    i = i.wrapping_mul(0x7feb352d);
    i ^= i >> 15;
    i = i.wrapping_mul(0x846ca68b);
    (i ^ (i >> 16)) as f32 / u32::MAX as f32
}
pub(super) fn noise(x: f32) -> f32 {
    let i = x.floor() as i32 as u32;
    let k = x - x.floor();
    hash(i) + (hash(i.wrapping_add(1)) - hash(i)) * k * k * (3. - 2. * k) - 0.5
}
pub(super) fn terrain(x: f32) -> f32 {
    0.16 * noise(x * 5.)
        + 0.061 * noise(x * 13.)
        + 0.026 * noise(x * 33.)
        + 0.012 * noise(x * 77.)
        + 0.004 * noise(x * 232.)
}
pub fn render(style: usize, day: super::daylight::Day, w: u32, h: u32) -> Vec<u8> {
    if (6..=8).contains(&style) {
        return super::daylight::render(style - 6, day, w, h);
    }
    let style = style.min(5);
    let night = style % 3 == 2;
    let c = COLORS[style].map(rgb);
    let mut out = Vec::with_capacity(w as usize * h as usize * 4);
    let aspect = w as f32 / h as f32;
    let columns: Vec<_> = (0..w)
        .map(|i| {
            let x = i as f32 / w as f32;
            let bank = (x - 0.58).abs();
            if style < 3 {
                [
                    0.53 - bank * 0.34 + terrain(x + 1.1),
                    0.63 - bank * 0.43 + terrain(x + 3.5),
                    0.71 - bank * 0.38 + terrain(x + 5.3),
                    0.94 - bank * 0.46 + terrain(x + 8.9) * 0.61,
                    1.1 - bank * 0.5 + terrain(x + 19.5) * 0.7,
                ]
            } else {
                [
                    0.32 + 0.24 * (x * 4.0 - 0.55).sin(),
                    0.56 + 0.21 * (x * 4.4 + 0.2).cos(),
                    0.61 + 0.26 * (x * 4.3 - 1.1).sin(),
                    0.79 + 0.19 * (x * 4.3 - 2.5).sin(),
                    1.02 + 0.34 * (x * 4.2 + 0.19).cos(),
                ]
            }
        })
        .collect();
    let sun = 0.357;
    let sun_y = if night { 0.264 } else { 0.362 };
    let glow = 1.;
    for j in 0..h {
        let y = j as f32 / h as f32;
        let line = hash(j * 1237);
        let sky = mix(c[0], c[1], y * 1.77);
        for (i, ridges) in columns.iter().enumerate() {
            let x = i as f32 / w as f32;
            let d2 = ((x - sun) * aspect).powi(2) + (y - sun_y).powi(2);
            let mut col = mix(sky, c[6], glow * 0.52 / (1. + d2 * 17.));
            if style < 3 {
                let rad = if night { 0.041 } else { 0.058 };
                if d2 < rad * rad + 0.001 {
                    let coverage = if night {
                        super::daylight::crescent((x - sun) * aspect, y - sun_y, rad, h)
                    } else {
                        ((rad - d2.sqrt()) * h as f32 + 0.5).clamp(0., 1.)
                    };
                    col = mix(
                        col,
                        if night { rgb(0xe6f4ff) } else { c[6] },
                        glow * coverage,
                    );
                }
                let lake = 0.653;
                if y < lake {
                    for k in 0..3 {
                        let z = y - ridges[k];
                        if z >= 0. {
                            let ridge = mix(c[k + 2], c[1], z * 2.3);
                            col = mix(col, ridge, z * h as f32 + 0.5)
                        }
                    }
                } else {
                    let depth = (y - lake) / (1. - lake);
                    let shift = (line - 0.5) * (0.002 + 0.028 * depth);
                    col = mix(c[1], c[3], 0.32 + depth * 0.72 + shift);
                    for k in 0..3 {
                        if lake - (y - lake) * 1.4 + shift > ridges[k] {
                            col = mix(col, c[k + 2], 0.18 + (k as f32) * 0.08);
                        }
                    }
                    let u = (x - sun + shift * 2.).abs();
                    let sparkle = (line * 1.9 - 0.84).clamp(0., 1.);
                    col = mix(
                        col,
                        c[6],
                        glow * 0.85 * sparkle / (1. + (u / (0.028 + depth * 0.07)).powi(2)),
                    );
                    if y > ridges[3] {
                        col = mix(c[4], c[5], 0.18 + depth * 0.38);
                    }
                    if y > ridges[4] {
                        col = c[5];
                    }
                }
            } else {
                for k in 0..5 {
                    let z = y - ridges[k];
                    if z > -0.13 {
                        let edge = (1. + z / 0.13).clamp(0., 1.);
                        col = mix(col, c[5], edge * edge * 0.14);
                        if z >= 0. {
                            let sheet = mix(
                                c[(k + 2).min(5)],
                                c[1],
                                (0.28 - z * 0.61 + 0.10 * (x - 0.6)).max(0.),
                            );
                            let sheet = mix(sheet, c[6], 0.26 / (1. + z * 120.));
                            col = mix(col, sheet, z * h as f32 + 0.5)
                        }
                    }
                }
            }
            let grain = (hash(j * w + i as u32) - 0.5) * 3.5;
            out.extend_from_slice(&[
                (col[0] + grain) as u8,
                (col[1] + grain) as u8,
                (col[2] + grain) as u8,
                255,
            ]);
        }
    }
    out
}
