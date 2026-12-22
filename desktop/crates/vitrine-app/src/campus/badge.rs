//! Native status overlay for the unchanged classroom widgets.
use vitrine_render::{gpu::Gpu, style::Transform2D};
use windows::{
    Win32::Graphics::{
        Direct2D::Common::{D2D_RECT_F, D2D1_COLOR_F},
        Direct2D::{D2D1_DRAW_TEXT_OPTIONS_CLIP, ID2D1DeviceContext},
        DirectWrite::{
            DWRITE_FONT_STRETCH_NORMAL, DWRITE_FONT_STYLE_NORMAL, DWRITE_FONT_WEIGHT_SEMI_BOLD,
            DWRITE_MEASURING_MODE_NATURAL, DWRITE_PARAGRAPH_ALIGNMENT_CENTER,
            DWRITE_TEXT_ALIGNMENT_CENTER,
        },
    },
    core::w,
};

pub fn draw(
    gpu: &Gpu,
    dc: &ID2D1DeviceContext,
    origin: Transform2D,
    size: (u32, u32),
    scale: f32,
    text: &str,
    full_card: bool,
) -> windows::core::Result<()> {
    let height = if full_card {
        size.1 as f32
    } else if text.contains('\n') {
        60.0
    } else {
        30.0
    } * scale;
    let dark = vitrine_script::appearance::is_dark();
    let color = |v: f32| D2D1_COLOR_F {
        r: v,
        g: v,
        b: v,
        a: 1.0,
    };
    let (x, y) = (origin.0[4], origin.0[5]);
    let rect = D2D_RECT_F {
        left: x + 2.0 * scale,
        top: y + (size.1 as f32 - height - 2.0 * scale).max(2.0 * scale),
        right: x + size.0 as f32 - 2.0 * scale,
        bottom: y + size.1 as f32 - 2.0 * scale,
    };
    unsafe {
        let format = gpu.dwrite.CreateTextFormat(
            w!("Microsoft YaHei UI"),
            None,
            DWRITE_FONT_WEIGHT_SEMI_BOLD,
            DWRITE_FONT_STYLE_NORMAL,
            DWRITE_FONT_STRETCH_NORMAL,
            20.0 * scale,
            w!("zh-CN"),
        )?;
        format.SetTextAlignment(DWRITE_TEXT_ALIGNMENT_CENTER)?;
        format.SetParagraphAlignment(DWRITE_PARAGRAPH_ALIGNMENT_CENTER)?;
        let fill = dc.CreateSolidColorBrush(&color(if dark { 0.12 } else { 0.97 }), None)?;
        let ink = dc.CreateSolidColorBrush(&color(if dark { 0.95 } else { 0.12 }), None)?;
        let mut previous = windows_numerics::Matrix3x2::identity();
        dc.GetTransform(&mut previous);
        dc.SetTransform(&windows_numerics::Matrix3x2::identity());
        dc.FillRectangle(&rect, &fill);
        dc.DrawText(
            &text.encode_utf16().collect::<Vec<_>>(),
            &format,
            &rect,
            &ink,
            D2D1_DRAW_TEXT_OPTIONS_CLIP,
            DWRITE_MEASURING_MODE_NATURAL,
        );
        dc.SetTransform(&previous);
    }
    Ok(())
}
