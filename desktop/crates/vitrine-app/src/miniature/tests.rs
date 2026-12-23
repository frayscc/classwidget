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
