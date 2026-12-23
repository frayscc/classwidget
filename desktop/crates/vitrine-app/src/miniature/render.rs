//! Orthographic, two-sided CPU rasterizer for data-only miniature v1.
//! Loaded once per distinct model, never in the UI / animation path.
use serde::Deserialize;
use std::f32::consts::TAU;
type V = [f32; 3];
const N: usize = 896;
const P: f32 = N as f32 / 10.6;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Model {
    version: u8,
    name: String,
    effect: String,
    objects: Vec<Object>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Object {
    shape: String,
    center: V,
    size: V,
    color: String,
    #[serde(default)]
    yaw: f32,
    #[serde(default)]
    glow: bool,
    #[serde(default)]
    vertices: Vec<V>,
    #[serde(default)]
    faces: Vec<[usize; 3]>,
}
pub(super) struct Picture {
    pub png: Vec<u8>,
    pub lights: Vec<[f32; 2]>,
    pub effect: String,
}
struct Canvas {
    z: Vec<f32>,
    rgb: Vec<V>,
    budget: usize,
}
fn project([x, y, z]: V) -> V {
    [
        N as f32 * 0.5 + P * x,
        N as f32 * 0.5 - P * (0.935 * y - 0.355 * z),
        P * (0.355 * y + 0.935 * z),
    ]
}
fn sub(a: V, b: V) -> V {
    std::array::from_fn(|i| a[i] - b[i])
}
fn cross(a: V, b: V) -> V {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn span(a: f32, b: f32, c: f32) -> std::ops::Range<usize> {
    (a.min(b).min(c) as usize).min(N)..((a.max(b).max(c) + 1.) as usize).min(N)
}
impl Canvas {
    fn triangle(&mut self, [a, b, c]: [V; 3], color: V, glow: bool) -> Option<()> {
        let u = sub(b, a);
        let v = sub(c, a);
        let n = cross(u, v);
        if n[2].abs() < 0.001 {
            return Some(());
        }
        let norm = n.iter().map(|k| k * k).sum::<f32>().sqrt().copysign(n[2]);
        let light = ((-0.48 * n[0] - 0.77 * n[1] + 0.42 * n[2]) / norm).max(0.);
        let rgb = std::array::from_fn(|i| {
            let diffuse = [0.62, 0.69, 0.81][i] + [0.54, 0.45, 0.3][i] * light;
            color[i] * diffuse + light.powi(16) * 16. + if glow { [74., 51., 15.][i] } else { 0. }
        });
        let xs = span(a[0], b[0], c[0]);
        let ys = span(a[1], b[1], c[1]);
        self.budget = self.budget.checked_sub(xs.len() * ys.len())?;
        for y in ys {
            for x in xs.clone() {
                let dx = x as f32 + 0.5 - a[0];
                let dy = y as f32 + 0.5 - a[1];
                let s = (dx * v[1] - dy * v[0]) / n[2];
                let t = (dy * u[0] - dx * u[1]) / n[2];
                if s >= -0.00001 && t >= -0.00001 && s + t <= 1.00001 {
                    let k = y * N + x;
                    let z = a[2] + s * u[2] + t * v[2];
                    if z > self.z[k] {
                        self.z[k] = z;
                        self.rgb[k] = rgb
                    }
                }
            }
        }
        Some(())
    }
    fn draw(&mut self, o: &Object) -> Option<()> {
        if o.color.len() != 7
            || !o.color.starts_with('#')
            || !o.color[1..].bytes().all(|c| c.is_ascii_hexdigit())
            || !o.center.iter().all(|v| v.abs() <= 10.)
            || !o.size.iter().all(|v| (0.001..=20.).contains(v))
            || o.yaw.abs() > 360.
        {
            return None;
        }
        let hex = u32::from_str_radix(&o.color[1..], 16).ok()?;
        let color = [16, 8, 0].map(|k| ((hex >> k) & 255u32) as f32);
        let (s, c) = o.yaw.to_radians().sin_cos();
        let transform = |v: V| {
            let [x, y, z]: V = std::array::from_fn(|i| v[i] * o.size[i]);
            project([
                x * c + z * s + o.center[0],
                y + o.center[1],
                z * c - x * s + o.center[2],
            ])
        };
        let mut tri = |a, b, c| self.triangle([a, b, c].map(transform), color, o.glow);
        if o.shape == "mesh" {
            if o.faces.is_empty() || !o.vertices.iter().flatten().all(|c| c.abs() <= 1.) {
                return None;
            }
            for &[a, b, c] in &o.faces {
                if a == b || a == c || b == c {
                    return None;
                }
                tri(
                    *o.vertices.get(a)?,
                    *o.vertices.get(b)?,
                    *o.vertices.get(c)?,
                )?;
            }
            return Some(());
        }
        if !o.vertices.is_empty() || !o.faces.is_empty() {
            return None;
        }
        if o.shape == "star" {
            let point = |i: usize| {
                let a = i as f32 * TAU / 10.;
                let r = if i.is_multiple_of(2) { 0.5 } else { 0.233 };
                [a.sin() * r, a.cos() * r, 0.]
            };
            for i in 0..10 {
                for z in [-0.5, 0.5] {
                    tri(point(i), point(i + 1), [0., 0., z])?
                }
            }
            return Some(());
        }
        let (steps, bands) = match o.shape.as_str() {
            "sphere" => (20, 12),
            "cylinder" | "cone" => (48, 1),
            "box" => (4, 1),
            _ => return None,
        };
        let ring = |i: usize, j: usize| {
            let a = i as f32 * TAU / steps as f32;
            let y = j as f32 / bands as f32 - 0.5;
            let (r, h, angle) = match o.shape.as_str() {
                "sphere" => {
                    let (s, c) = (y * TAU / 2.).sin_cos();
                    (0.5 * c, 0.5 * s, a)
                }
                "box" => (std::f32::consts::FRAC_1_SQRT_2, y, a + TAU / 8.),
                "cone" => (0.25 - 0.5 * y, y, a),
                _ => (0.5, y, a),
            };
            [r * angle.sin(), h, r * angle.cos()]
        };
        for i in 0..steps {
            for j in 0..bands {
                let a = ring(i, j);
                let b = ring(i + 1, j);
                let c = ring(i + 1, j + 1);
                let d = ring(i, j + 1);
                tri(a, b, c)?;
                tri(a, c, d)?;
                if bands == 1 {
                    tri(a, b, [0., -0.5, 0.])?;
                    tri(c, d, [0., 0.5, 0.])?
                }
            }
        }
        Some(())
    }
    fn finish(&self) -> Option<Vec<u8>> {
        let mut bytes = Vec::with_capacity(N * N);
        for y in (0..N).step_by(2) {
            for x in (0..N).step_by(2) {
                let k = y * N + x;
                let mut rgb = [0.; 3];
                let mut count = 0;
                for j in [k, k + 1, k + N, k + N + 1] {
                    if self.z[j].is_finite() {
                        count += 1;
                        // Short-range shadows lend contact to overlapping branches and snow.
                        let mut shade = 1.;
                        if (20..N - 20).contains(&x) && (20..N - 20).contains(&y) {
                            for t in [
                                j - N * 6,
                                j - 6,
                                j + 6,
                                j + N * 6,
                                j - N * 18 - 14,
                                j - N * 16 + 9,
                                j + N * 13 - 12,
                                j + N * 15 + 17,
                            ] {
                                let d = self.z[t] - self.z[j];
                                if (9.0..170.).contains(&d) {
                                    shade -= 0.032
                                }
                            }
                        }
                        for (dst, src) in rgb.iter_mut().zip(self.rgb[j]) {
                            *dst += src * shade
                        }
                    }
                }
                bytes.extend(rgb.map(|v| (v / count.max(1) as f32) as u8));
                bytes.push((count * 255 / 4) as u8);
            }
        }
        let mut data = vec![];
        let mut encoder = png::Encoder::new(&mut data, (N / 2) as u32, (N / 2) as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.write_header().ok()?.write_image_data(&bytes).ok()?;
        Some(data)
    }
}
pub(super) fn render(data: &[u8]) -> Option<Picture> {
    if data.len() > 524288 {
        return None;
    }
    let m: Model = serde_json::from_slice(data).ok()?;
    if m.version != 1
        || !matches!(m.effect.as_str(), "snow" | "sparkle" | "none")
        || m.name.trim().is_empty()
        || m.name.chars().count() > 40
        || !(1..=512).contains(&m.objects.len())
        || m.objects.iter().map(|o| o.vertices.len()).sum::<usize>() > 4096
        || m.objects.iter().map(|o| o.faces.len()).sum::<usize>() > 4096
    {
        return None;
    }
    let mut canvas = Canvas {
        z: vec![f32::NEG_INFINITY; N * N],
        rgb: vec![[0.; 3]; N * N],
        budget: 48_000_000,
    };
    for o in &m.objects {
        canvas.draw(o)?
    }
    let mut lights = vec![];
    for o in m.objects.iter().filter(|o| o.glow) {
        let [x, y, z] = project(o.center);
        if !(0.0..N as f32).contains(&x) || !(0.0..N as f32).contains(&y) {
            continue;
        }
        if canvas.z[y as usize * N + x as usize] > z + P * o.size[2].max(o.size[1]) * 0.75 {
            continue;
        }
        lights.push([x / N as f32, y / N as f32]);
        if lights.len() == 24 {
            break;
        }
    }
    Some(Picture {
        png: canvas.finish()?,
        lights,
        effect: m.effect,
    })
}
