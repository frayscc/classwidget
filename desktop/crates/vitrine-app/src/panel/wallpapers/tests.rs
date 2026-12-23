use super::*;
// Encode these raw, deterministic buffers as a HEIF fixture outside the app.
#[test]
#[ignore]
fn export_fixture_frames() {
    let dir = PathBuf::from(std::env::var_os("CLASSWIDGET_TEST_SNAPSHOTS").unwrap());
    for i in 0..12 {
        let rgba = landscape::render(6, Day::local(i as f64 * 120.), 960, 540);
        std::fs::write(dir.join(format!("{i}.rgba")), rgba).unwrap();
    }
}
#[test]
fn custom_times() {
    let mut a = Asset {
        name: "Example".into(),
        count: 7,
        custom: vec![],
        rise: 360,
        set: 1080,
        schedule: Schedule::Clock(
            [0, 300, 360, 480, 1050, 1140, 1260]
                .into_iter()
                .enumerate()
                .map(|(k, t)| Stamp {
                    i: (k + 1) % 7,
                    t: t as f64 / 1440.,
                })
                .collect(),
        ),
    };
    a.custom = a.defaults();
    assert_eq!(a.custom, [1260, 0, 300, 360, 480, 1050, 1140]);
    let sky = Sky::at(Utc::now(), (22.54, 114.06));
    a.custom[1] = 90;
    assert_eq!(a.at_minute(&sky, 89), 0);
    assert_eq!(a.at_minute(&sky, 90), 1);
    assert_eq!(a.at_minute(&sky, 299), 1);
    assert_eq!(a.at_minute(&sky, 300), 2);
    assert_eq!(a.at_minute(&sky, 1439), 0);
    assert!(a.validate().is_ok());
    a.custom[1] = 300;
    assert!(a.validate().is_err());
    a.custom[1] = 1440;
    assert!(a.validate().is_err());
    a.custom.clear();
    assert_eq!(a.at_minute(&sky, 0), a.frame(&sky));
}
#[test]
fn solar_clock() {
    let mut p = Preview {
        style: 10,
        id: String::new(),
        location: Some((22.54, 114.06, chrono_tz::Asia::Shanghai)),
        date: "2026-06-21".parse().unwrap(),
        revision: None,
        custom: vec![],
    };
    let summer = p.events();
    p.date = "2026-12-21".parse().unwrap();
    let winter = p.events();
    println!("Shenzhen summer {summer:?}, winter {winter:?}");
    assert!(summer.0 + 45 < winter.0 && summer.1 > winter.1 + 60);
    let mut a = Asset {
        name: "test".into(),
        count: 2,
        custom: vec![],
        rise: 360,
        set: 1080,
        schedule: Schedule::Pair { l: 1, d: 0 },
    };
    for location in [
        (22.54, 114.06, chrono_tz::Asia::Shanghai),
        (40.71, -74., chrono_tz::America::New_York),
        (-33.87, 151.21, chrono_tz::Australia::Sydney),
    ] {
        p.location = Some(location);
        let (rise, set) = p.events();
        println!("{location:?}: {rise} {set}");
        assert!((240..540).contains(&rise) && (960..1260).contains(&set));
        assert_eq!(a.frame(&p.sky(720)), 1);
        assert_eq!(a.frame(&p.sky(0)), 0);
        for m in 0..1440 {
            let t = p.at(m);
            assert_eq!(
                a.frame(&p.sky(m)),
                a.frame(&Sky::at(t, (location.0, location.1)))
            );
        }
    }
    a.schedule = Schedule::Clock(vec![Stamp { i: 1, t: 0.25 }, Stamp { i: 0, t: 0.75 }]);
    assert_eq!(a.frame(&p.sky(720)), 1);
    assert_eq!(a.frame(&p.sky(1439)), 0);
    a.schedule = Schedule::Solar(vec![
        Sun {
            i: 0,
            a: 10.,
            z: 359.,
        },
        Sun {
            i: 1,
            a: 10.,
            z: 150.,
        },
    ]);
    assert_eq!(
        a.frame(&Sky {
            altitude: 10.,
            azimuth: 1.,
            half: 360.,
            offset: 100.
        }),
        0
    );
    a.schedule = Schedule::Pair { l: 2, d: 0 };
    assert!(a.validate().is_err());
    assert!(folder("../").is_err());
}
#[test]
#[ignore]
fn native_import_preview() {
    let dir = PathBuf::from(std::env::var_os("CLASSWIDGET_TEST_SNAPSHOTS").unwrap());
    assert!(std::env::var_os("CLASSWIDGET_DATA_DIR").is_some());
    let id = list()
        .into_iter()
        .find(|id| {
            read(&folder(id).unwrap()).unwrap().name
                == std::env::var("CW_SCENE").unwrap_or("sun".into())
        })
        .unwrap();
    let ui = PanelWindow::new().unwrap();
    ui.set_ui_font(s("Microsoft YaHei UI"));
    init_paper(&ui, &Config::default());
    select(&ui, &id, 0);
    ui.set_page(18);
    ui.set_version(s(crate::brand::VERSION));
    ui.set_theme(1);
    ui.set_paper_weather(true);
    ui.set_paper_city(s("深圳"));
    ui.set_paper_style(10);
    ui.set_follow_now(false);
    ui.set_minute(0.);
    let _timeline = install(&ui);
    ui.show().unwrap();
    ui.window().set_size(slint::PhysicalSize::new(1440, 1400));
    let mut n = 0;
    let weak = ui.as_weak();
    let timer = slint::Timer::default();
    let last = dir.join("day-23.png");
    timer.start(
        slint::TimerMode::Repeated,
        std::time::Duration::from_millis(380),
        move || {
            let ui = weak.upgrade().unwrap();
            if !ui.get_clock_label().starts_with(&hm(n * 60)) {
                return;
            }
            let im = ui.window().take_snapshot().unwrap();
            vitrine_render::compose::write_png(
                &dir.join(format!("day-{n:02}.png")),
                im.width(),
                im.height(),
                im.as_bytes(),
            )
            .unwrap();
            n += 1;
            if n == 24 {
                slint::quit_event_loop().unwrap()
            } else {
                ui.set_minute((n * 60) as f32)
            }
        },
    );
    let timeout = slint::Timer::default();
    timeout.start(
        slint::TimerMode::SingleShot,
        std::time::Duration::from_secs(55),
        || {
            let _ = slint::quit_event_loop();
        },
    );
    ui.run().unwrap();
    assert!(last.exists());
}
#[test]
#[ignore]
fn imported_glass() {
    use vitrine_render::{backdrop::*, gpu::Gpu, style::BackdropFilter};
    assert!(std::env::var_os("CLASSWIDGET_DATA_DIR").is_some());
    unsafe {
        let _ = windows::Win32::System::Com::CoInitializeEx(
            None,
            windows::Win32::System::Com::COINIT_MULTITHREADED,
        );
    }
    let gpu = Gpu::new(false).unwrap();
    let dc = gpu.new_context().unwrap();
    let id = list()
        .into_iter()
        .find(|i| read(&folder(i).unwrap()).unwrap().name == "sun")
        .unwrap();
    let mut cache = BackdropCache::new();
    for i in 0..2 {
        let img = image(&folder(&id).unwrap(), i, false).unwrap();
        let mut source =
            crate::glass::preview_source(&crate::glass::Backdrop::Default, 1280, 720, 1.);
        source.image = WallpaperImage::Pixels(Arc::new(Pixels {
            w: img.width(),
            h: img.height(),
            rgba: img.into_rgba8().into_raw(),
        }));
        source.position = Position::Stretch;
        assert!(cache.store.set_sources(vec![source]));
        cache.ensure(
            &dc,
            &gpu.wic,
            crate::glass::PREVIEW,
            &[BackdropFilter {
                blur: 16.,
                saturate: 1.4,
            }],
        );
        assert!(cache.bytes() > 0);
        println!("backdrop bytes {}", cache.bytes());
    }
}
