use super::*;
use crate::shortcuts::{Action, Change, is_card, read, revision};

pub(super) fn sync(ui: &PanelWindow, item: &Instance) {
    ui.set_settings_shortcuts(is_card(item));
    ui.set_shortcut_error(s(""));
    ui.set_shortcut_web_form(false);
    ui.set_shortcut_revision(s(""));
    ui.set_shortcut_items(ModelRc::default());
    if !is_card(item) {
        return;
    }
    let items = match read(item) {
        Ok(v) => v,
        Err(e) => {
            ui.set_shortcut_error(s(e));
            return;
        }
    };
    ui.set_shortcut_revision(s(revision(item).unwrap_or_default()));
    let rows = items
        .into_iter()
        .map(|v| ShortcutRow {
            can_mark: v.can_mark(),
            kind: s(match v.kind() {
                "web" => "网页",
                "app" => "程序",
                "folder" => "文件夹",
                _ => "系统",
            }),
            path: s(v.description()),
            label: s(v.label),
            glyph: s(v.glyph),
        })
        .collect::<Vec<_>>();
    ui.set_shortcut_items(ModelRc::new(VecModel::from(rows)));
}

pub(super) fn change(
    ui: &PanelWindow,
    st: &mut State,
    action: &str,
    index: i32,
    name: &str,
    glyph: &str,
) {
    let Some(instance) = st.editing.clone() else {
        return;
    };
    if ui.get_page() != 4 || !ui.get_settings_shortcuts() {
        return;
    }
    let Ok(index) = usize::try_from(index) else {
        return;
    };
    let expected = ui.get_shortcut_revision().to_string();
    let action = match action {
        "folder" | "app" => {
            let folder = action == "folder";
            // Defer the modal picker until with! has released its State
            // borrow. Its nested Win32 loop may process timers and lock events.
            let weak = ui.as_weak();
            slint::Timer::single_shot(std::time::Duration::ZERO, move || {
                let Some(ui) = weak.upgrade() else { return };
                if !crate::security::client_alive() {
                    return;
                }
                let Some(path) = pick(&ui, folder) else {
                    return;
                };
                on_ui(move |ui, st| {
                    if ui.get_page() == 4
                        && st.editing.as_ref() == Some(&instance)
                        && ui.get_settings_shortcuts()
                    {
                        commit(ui, st, instance, expected, Action::Add { path, folder });
                    }
                });
            });
            return;
        }
        "web" => Action::Website {
            address: name.into(),
            name: glyph.into(),
        },
        "computer" => Action::Computer,
        "recycle" => Action::Recycle,
        "up" => Action::MoveUp(index),
        "edit" => Action::Edit(index, name.into(), glyph.into()),
        "remove" => Action::Remove(index),
        _ => return,
    };
    commit(ui, st, instance, expected, action);
}

fn commit(ui: &PanelWindow, st: &mut State, instance: String, expected: String, action: Action) {
    let change = Change {
        instance: instance.clone(),
        expected: (!expected.is_empty()).then_some(expected),
        action,
    };
    // The picker may have outlived the login. The original panel session
    // authorizes the host commit and stale revisions cannot change a new row.
    match crate::security::mutate(crate::security::Op::ChangeShortcut(change)) {
        Ok(_) => {
            st.reload_layout();
            if let Some(item) = st.layout.instance(&instance) {
                sync(ui, item)
            }
            notify();
        }
        Err(e) => ui.set_shortcut_error(s(e)),
    }
}

fn pick(ui: &PanelWindow, folder: bool) -> Option<String> {
    use windows::Win32::System::Com::*;
    use windows::Win32::UI::Shell::{Common::COMDLG_FILTERSPEC, *};
    use windows::core::w;
    unsafe {
        let dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_INPROC_SERVER).ok()?;
        let mut flags = dialog.GetOptions().ok()?
            | FOS_FORCEFILESYSTEM
            | FOS_PATHMUSTEXIST
            | FOS_DONTADDTORECENT
            | FOS_NOCHANGEDIR;
        if folder {
            flags |= FOS_PICKFOLDERS;
            dialog.SetTitle(w!("选择学科文件夹")).ok()?;
        } else {
            flags |= FOS_FILEMUSTEXIST;
            dialog.SetTitle(w!("选择常用程序")).ok()?;
            dialog
                .SetFileTypes(&[COMDLG_FILTERSPEC {
                    pszName: w!("应用程序"),
                    pszSpec: w!("*.exe"),
                }])
                .ok()?;
        }
        dialog.SetOptions(flags).ok()?;
        dialog.Show(crate::chrome::hwnd(ui.window())).ok()?;
        let path = dialog
            .GetResult()
            .ok()?
            .GetDisplayName(SIGDN_FILESYSPATH)
            .ok()?;
        let out = path.to_string().ok();
        CoTaskMemFree(Some(path.0 as *const _));
        out
    }
}
