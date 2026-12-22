//! Live desktop images are used only while viewing the widgets. The panel
//! has no copy of the underlying class data and never runs a second script.
use super::*;
use crate::runtime::thumbnails::{BATCH, HEIGHT, WIDTH};
use base64::prelude::{BASE64_STANDARD, Engine as _};
use std::time::{Duration, Instant};

#[derive(Default)]
pub(super) struct Refresh {
    last: Option<Instant>,
    generation: u64,
    busy: bool,
}

fn image(value: &Value) -> Option<slint::Image> {
    let pixels = BASE64_STANDARD.decode(value.as_str()?).ok()?;
    if pixels.len() != (WIDTH * HEIGHT * 4) as usize {
        return None;
    }
    Some(slint::Image::from_rgba8(slint::SharedPixelBuffer::<
        slint::Rgba8Pixel,
    >::clone_from_slice(
        &pixels, WIDTH, HEIGHT
    )))
}

fn update(ui: &PanelWindow, st: &mut State, frames: &Map<String, Value>) {
    let rows = ui.get_instances();
    let mut gallery = HashMap::new();
    for index in 0..rows.row_count() {
        let Some(mut row) = rows.row_data(index) else {
            continue;
        };
        let Some(entry) = st.layout.instance(row.id.as_str()) else {
            continue;
        };
        if !teaching_widget(&entry.package, &entry.widget) {
            continue;
        }
        row.preview = frames.get(&entry.id).and_then(image).unwrap_or_default();
        if st.editing.as_ref() == Some(&entry.id) && !ui.get_settings_sync_note().is_empty() {
            ui.set_settings_preview(row.preview.clone());
        }
        if row.preview.size().width != 0 {
            gallery
                .entry((entry.package.clone(), entry.widget.clone()))
                .or_insert_with(|| row.preview.clone());
        }
        rows.set_row_data(index, row);
    }
    for row in &mut st.gallery.rows {
        if teaching_widget(&row.package, &row.widget) {
            row.preview = gallery
                .get(&(row.package.to_string(), row.widget.to_string()))
                .cloned()
                .unwrap_or_default();
        }
    }
    for part in &st.gallery.parts {
        for (index, source) in part.members.iter().enumerate() {
            if let Some(mut row) = part.model.row_data(index)
                && teaching_widget(&row.package, &row.widget)
            {
                row.preview = st.gallery.rows[*source].preview.clone();
                part.model.set_row_data(index, row);
            }
        }
    }
    if ui.get_detail_teaching() {
        let row = ui.get_detail();
        ui.set_detail_preview(
            gallery
                .get(&(row.package.to_string(), row.widget.to_string()))
                .cloned()
                .unwrap_or_default(),
        );
    }
}

pub(super) fn poll(ui: &PanelWindow, st: &mut State, navigated: bool) {
    if navigated {
        st.thumbnails.generation = st.thumbnails.generation.wrapping_add(1);
        st.thumbnails.busy = false;
        st.thumbnails.last = None;
        if !matches!(ui.get_page(), 0 | 1 | 4 | 5) {
            update(ui, st, &Map::new());
        }
    }
    if !matches!(ui.get_page(), 0 | 1 | 4 | 5)
        || st.thumbnails.busy
        || st
            .thumbnails
            .last
            .is_some_and(|last| last.elapsed() < Duration::from_millis(1800))
    {
        return;
    }
    let ids: Vec<_> = st
        .layout
        .instances
        .iter()
        .filter(|i| teaching_widget(&i.package, &i.widget))
        .map(|i| i.id.clone())
        .collect();
    if ids.is_empty() {
        return;
    }
    st.thumbnails.last = Some(Instant::now());
    st.thumbnails.busy = true;
    let generation = st.thumbnails.generation;
    std::thread::spawn(move || {
        let mut result = Map::new();
        for batch in ids.chunks(BATCH) {
            let op = crate::security::Op::Campus(crate::campus::Command::Thumbnails {
                ids: batch.to_vec(),
            });
            match crate::security::mutate(op) {
                Ok(Value::Object(frames)) => result.extend(frames),
                _ => {
                    result.clear();
                    break;
                }
            }
        }
        on_ui(move |ui, st| {
            if st.thumbnails.generation == generation {
                st.thumbnails.busy = false;
                update(ui, st, &result);
            }
        });
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_complete_frames() {
        assert!(image(&Value::String("bm8=".into())).is_none());
        let frame = BASE64_STANDARD.encode(vec![180u8; (WIDTH * HEIGHT * 4) as usize]);
        assert_eq!(image(&Value::String(frame)).unwrap().size().width, WIDTH);
    }
}
