//! Share exactly the same six paint roles as shared/colors.ts.
//! Old packages and third-party option lists retain their normal combo box.
use super::*;
use slint::Color;
use std::sync::LazyLock;

const COLORS: &str = include_str!("../../../../../shared/accent-palette.json");

static TONES: LazyLock<HashMap<String, [String; 6]>> =
    LazyLock::new(|| serde_json::from_str(COLORS).expect("validated teaching palette"));

fn paint(hex: &str) -> Color {
    let rgb = u32::from_str_radix(&hex[1..], 16).expect("six digit design token");
    Color::from_rgb_u8((rgb >> 16) as u8, (rgb >> 8) as u8, rgb as u8)
}

pub(super) fn decorate(
    row: &mut SettingRow,
    def: &SettingDef,
    inst: &Instance,
    values: &Map<String, Value>,
) {
    if inst.package != crate::data_core::TEACHING_PACKAGE
        || row.key != "color"
        || row.kind != 3
        || def.options.len() != 36
    {
        return;
    }
    let dark = match values.get("theme").and_then(Value::as_str) {
        Some("dark") => true,
        Some("light") => false,
        _ => vitrine_script::appearance::is_dark(),
    };
    let material = values
        .get("material")
        .and_then(Value::as_str)
        .unwrap_or("neutral");
    let mut paints = Vec::with_capacity(36);
    for option in &def.options {
        let Some(c) = option.value.as_str().and_then(|name| TONES.get(name)) else {
            return;
        };
        let variant = usize::from(dark);
        let (base, ink) = match material {
            "colorful" => (c[2 + variant].as_str(), "#FFFFFF"),
            "tinted" => (c[4 + variant].as_str(), c[variant].as_str()),
            _ => (
                if dark { "#1C1C20" } else { "#FFFFFF" },
                c[variant].as_str(),
            ),
        };
        let (bg, fg, disc) = match inst.widget.as_str() {
            "shortcuts" => (c[2].as_str(), "#FFFFFF", c[2].as_str()),
            "flip-clock" if dark => ("#323238", c[1].as_str(), c[1].as_str()),
            "flip-clock" if material == "colorful" => ("#FFFFFF", c[2].as_str(), c[2].as_str()),
            "flip-clock" => (c[2].as_str(), "#FFFFFF", c[2].as_str()),
            _ => (base, ink, if material == "colorful" { base } else { ink }),
        };
        paints.push(AccentPaint {
            base: paint(bg),
            ink: paint(fg),
            disc: paint(disc),
            name: s(option.label.as_str()),
        });
    }
    row.kind = 6;
    row.swatches = ModelRc::new(VecModel::from(paints));
}

#[test]
fn native_color_picker_respects_theme_and_returns_schema_index() {
    use slint::platform::{
        self,
        software_renderer::{MinimalSoftwareWindow, RepaintBufferType},
    };
    struct Offscreen;
    impl platform::Platform for Offscreen {
        fn create_window_adapter(
            &self,
        ) -> Result<Rc<dyn platform::WindowAdapter>, slint::PlatformError> {
            Ok(MinimalSoftwareWindow::new(RepaintBufferType::NewBuffer))
        }
    }
    platform::set_platform(Box::new(Offscreen)).unwrap();
    let ui = PanelWindow::new().unwrap();
    ui.set_ui_font(s("Microsoft YaHei UI"));
    ui.set_settings_title(s("值日"));
    ui.set_page(4);
    let schema =
        SettingsSchema::parse(include_str!("../../../../../src/duty/settings.json")).unwrap();
    let def = schema.get("color").unwrap();
    let mut settings = schema.defaults();
    settings.insert("theme".into(), Value::String("dark".into()));
    let mut row = setting_row("color", def, &Value::String("blue".into()), "", true);
    let mut inst: Instance = serde_json::from_value(serde_json::json!({
        "id":"sample","package":"demo","widget":"duty","monitor":"test","x":0,"y":0,"w":4,"h":4
    }))
    .unwrap();
    decorate(&mut row, def, &inst, &settings);
    assert_eq!(row.kind, 3);
    inst.package = crate::data_core::TEACHING_PACKAGE.into();
    decorate(&mut row, def, &inst, &settings);
    assert_eq!(row.swatches.row_count(), 36);
    assert_eq!(
        row.swatches.row_data(row.selected as usize).unwrap().disc,
        paint("#91C4FF")
    );
    ui.set_settings(ModelRc::new(VecModel::from(vec![row])));
    let picked = Rc::new(RefCell::new(None));
    ui.on_set_choice({
        let picked = picked.clone();
        move |k, i| *picked.borrow_mut() = Some((k.to_string(), i))
    });
    ui.window().set_size(slint::PhysicalSize::new(980, 680));
    ui.show().unwrap();
    let click = |x, y| {
        let position = slint::LogicalPosition::new(x, y);
        let button = platform::PointerEventButton::Left;
        ui.window()
            .dispatch_event(platform::WindowEvent::PointerPressed { position, button });
        ui.window()
            .dispatch_event(platform::WindowEvent::PointerReleased { position, button });
    };
    let _ = ui.window().take_snapshot().unwrap();
    std::thread::sleep(std::time::Duration::from_millis(250));
    platform::update_timers_and_animations();
    let _ = ui.window().take_snapshot().unwrap();
    click(850., 346.);
    assert!(
        ui.get_accent_open(),
        "real setting button should open the palette"
    );
    let im = ui.window().take_snapshot().unwrap();
    if let Some(dir) = std::env::var_os("CLASSWIDGET_TEST_SNAPSHOTS") {
        std::fs::write(
            std::path::PathBuf::from(dir).join("accent.rgba"),
            im.as_bytes(),
        )
        .unwrap();
    }
    click(150., 200.);
    assert!(!ui.get_accent_open());
    assert!(picked.borrow().is_none());
    let _ = ui.window().take_snapshot().unwrap();
    click(850., 346.);
    let _ = ui.window().take_snapshot().unwrap();
    click(306., 265.);
    assert_eq!(*picked.borrow(), Some(("color".into(), 0)));
    assert!(!ui.get_accent_open());
    ui.hide().unwrap();
}
