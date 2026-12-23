use super::*;
use std::{
    io::{BufRead, BufReader, Write},
    net::TcpListener,
};

#[test]
fn geometry_and_catalog_fail_closed() {
    let mut input: Value = serde_json::from_slice(TREE).unwrap();
    input["objects"][0]["url"] = json!("file:///");
    assert!(render::render(&serde_json::to_vec(&input).unwrap()).is_none());
    input["objects"][0] = json!({"shape":"mesh","vertices":[[0,0,0],[1,0,0],[0,1,0]],"color":"#123456","center":[0,0,0],"size":[1,1,1],"faces":[[1,2,3]]});
    assert!(render::render(&serde_json::to_vec(&input).unwrap()).is_none());
    assert!(render::render(&vec![0; 524289]).is_none());
    assert!(bounded(&[0u8; 9][..], 8).is_none());
    for id in ["../path", "/", "id", "https://example.invalid", "a"] {
        let listing = json!({"scenes":[{"id":"christmas","name":"tree","size":5,"sha256":sha(TREE)},{"id":id,"name":"test","size":42,"sha256":sha(TREE)}]});
        assert!(parse(&serde_json::to_vec(&listing).unwrap()).is_none());
    }
}

#[test]
fn chosen_model_survives_offline_reload_but_not_deletion_or_corruption() {
    let root = std::env::temp_dir().join(classroom_security::random_nonce().replace('/', "_"));
    let bytes=br##"{"version":1,"name":"Tent","effect":"sparkle","objects":[{"shape":"cone","size":[7,6,7],"center":[0,0,0],"color":"#4529ff"}]}"##;
    let id = sha(bytes);
    let mut lib = json!({"scenes":[{"id":"christmas","name":"tree","size":TREE.len(),"sha256":sha(TREE)},{"id":id,"name":"Tent","size":bytes.len(),"sha256":id}]});
    let socket = TcpListener::bind("127.0.0.1:0").unwrap();
    let server = format!("http://{}", socket.local_addr().unwrap());
    let replies = [
        (
            "/api/v1/scenes".to_string(),
            serde_json::to_vec(&lib).unwrap(),
        ),
        (format!("/api/v1/scenes/{id}"), bytes.to_vec()),
    ];
    let thread = std::thread::spawn(move || {
        for (path, reply) in replies {
            let (mut conn, _) = socket.accept().unwrap();
            let mut reader = BufReader::new(&conn);
            let mut line = String::new();
            reader.read_line(&mut line).unwrap();
            assert!(line.starts_with(&format!("GET {path} ")));
            loop {
                line.clear();
                if reader.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                    break;
                }
            }
            write!(
                conn,
                "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                reply.len()
            )
            .unwrap();
            conn.write_all(&reply).unwrap();
        }
    });
    let ids = std::slice::from_ref(&id);
    let frames = refresh(&server, &root, ids, &Frames::new(), true);
    assert_eq!(frames[&id].value["effect"], "sparkle");
    thread.join().unwrap();
    let disk = refresh(&server, &root, ids, &Frames::new(), false);
    assert_eq!(disk[&id].value, frames[&id].value);
    let asset = root.join(format!("{id}.json"));
    std::fs::write(&asset, vec![b' '; bytes.len()]).unwrap();
    assert!(refresh(&server, &root, ids, &Frames::new(), false).is_empty());
    lib["scenes"].as_array_mut().unwrap().pop();
    let index = root.join("index.json");
    std::fs::write(&index, serde_json::to_vec(&lib).unwrap()).unwrap();
    assert!(refresh(&server, &root, ids, &disk, false).is_empty());
    let default = bake(TREE).unwrap();
    assert!(
        default.value["image"]
            .as_str()
            .unwrap()
            .starts_with("data:image/png;base64,iVBOR")
    );
    assert!(!default.value["lights"].as_array().unwrap().is_empty());
    std::fs::remove_file(asset).unwrap();
    std::fs::remove_file(index).unwrap();
    std::fs::remove_dir(root).unwrap();
}

#[test]
fn ai_guide_example_bakes_in_native_renderer() {
    let bytes = include_bytes!("../../../../../docs/phase23/examples/star-bay.json");
    let scene = bake(bytes).unwrap();
    assert_eq!(scene.value["effect"], "sparkle");
    assert!(!scene.value["lights"].as_array().unwrap().is_empty());
}

// Exercise the live path: the host first mounts an empty card, then asynchronously
// delivers the model. Reusing one renderer catches stale frames missed by CLI snapshots.
#[test]
fn animated_frames_after_late_delivery_and_resume() {
    use crate::instance::WidgetInstance;
    use vitrine_render::{compose::render_offscreen, gpu::Gpu, style::Transform2D};
    use windows::Win32::System::Com::{COINIT_APARTMENTTHREADED, CoInitializeEx};
    unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok().unwrap() };
    struct Apartment;
    impl Drop for Apartment {
        fn drop(&mut self) {
            unsafe { windows::Win32::System::Com::CoUninitialize() }
        }
    }
    let _apartment = Apartment;
    let pkg = vitrine_widgets::package::open_dir(
        &Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../dist"),
    )
    .unwrap();
    let gpu = Gpu::new(false).unwrap();
    let dc = gpu.new_context().unwrap();
    let mut w =
        WidgetInstance::new(&gpu, &pkg, "scene", "motion-test", "{}", "{}", (344., 344.)).unwrap();
    let paint = |w: &mut WidgetInstance| {
        w.pump();
        let now = w.now();
        assert!(w.renderer.needs_paint(now));
        w.renderer.prepare(now);
        render_offscreen(&dc, 344, 344, |dc| {
            w.renderer.paint(&gpu, dc, Transform2D::IDENTITY, now, None)
        })
        .unwrap()
    };
    let loading = paint(&mut w);
    let scene = bake(TREE).unwrap();
    let set = |w: &mut WidgetInstance, animate: bool| {
        assert!(w.apply_settings(
            &json!({"_scene":scene.value,"animate":animate,"material":"transparent"}).to_string()
        ))
    };
    set(&mut w, true);
    let mut last = paint(&mut w);
    assert!(last != loading);
    for delay in [140, 180, 640, 140] {
        std::thread::sleep(Duration::from_millis(delay));
        w.fire_timers();
        let next = paint(&mut w);
        let changes = next
            .as_chunks::<4>()
            .0
            .iter()
            .zip(last.as_chunks::<4>().0)
            .filter(|(a, b)| a != b)
            .count();
        println!("after {delay} ms changed pixels: {changes}");
        assert!(changes > 30);
        last = next;
    }
    set(&mut w, false);
    w.pump();
    assert!(w.script.next_timer_in().is_none());
    set(&mut w, true);
    w.pump();
    assert!(w.script.next_timer_in().is_some());
    // Exercise the two types of SVG updates separately. Suppressing only the
    // flakes leaves the glow points; removing the lights tests only motion.
    for snow_only in [true, false] {
        let mut frame = (*scene.value).clone();
        if snow_only {
            frame["lights"] = json!([]);
        } else {
            frame["effect"] = json!("lights");
        }
        assert!(w.apply_settings(
            &json!({"_scene":frame,"animate":true,"material":"transparent"}).to_string()
        ));
        let start = paint(&mut w);
        std::thread::sleep(Duration::from_millis(180));
        w.fire_timers();
        let end = paint(&mut w);
        assert!(start != end, "frozen animation: snow_only={snow_only}");
    }
}
