use crate::platform::DisplayInfo;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq)]
pub struct RectF64 {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub struct CropRectU32 {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

pub fn logical_to_physical_crop(
    selection: RectF64,
    display: &DisplayInfo,
    img_w: u32,
    img_h: u32,
) -> Result<CropRectU32, String> {
    if img_w == 0 || img_h == 0 {
        return Err("target image dimensions must be non-zero".to_string());
    }
    if !selection.x.is_finite()
        || !selection.y.is_finite()
        || !selection.w.is_finite()
        || !selection.h.is_finite()
    {
        return Err("selection coordinates must be finite".to_string());
    }
    if !display.scale_factor.is_finite() || display.scale_factor <= 0.0 {
        return Err("display scale factor must be positive".to_string());
    }
    if selection.w == 0.0 || selection.h == 0.0 {
        return Err("selection width and height must be non-zero".to_string());
    }

    let sel_x1 = selection.x.min(selection.x + selection.w);
    let sel_x2 = selection.x.max(selection.x + selection.w);
    let sel_y1 = selection.y.min(selection.y + selection.h);
    let sel_y2 = selection.y.max(selection.y + selection.h);

    let max_w = img_w as f64;
    let max_h = img_h as f64;

    let px1 = ((sel_x1 - display.x) * display.scale_factor)
        .round()
        .clamp(0.0, max_w);
    let py1 = ((sel_y1 - display.y) * display.scale_factor)
        .round()
        .clamp(0.0, max_h);
    let px2 = ((sel_x2 - display.x) * display.scale_factor)
        .round()
        .clamp(0.0, max_w);
    let py2 = ((sel_y2 - display.y) * display.scale_factor)
        .round()
        .clamp(0.0, max_h);

    if px2 <= px1 || py2 <= py1 {
        return Err("selection does not overlap target display bounds".to_string());
    }

    let x = px1 as u32;
    let y = py1 as u32;
    let width = (px2 - px1) as u32;
    let height = (py2 - py1) as u32;

    if width == 0 || height == 0 {
        return Err("clamped crop region is empty".to_string());
    }

    Ok(CropRectU32 {
        x,
        y,
        width,
        height,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_negative_origin_secondary_retina_display_selection_without_oob() {
        let d = DisplayInfo {
            id: 2,
            x: -1440.0,
            y: 0.0,
            width: 1440.0,
            height: 900.0,
            scale_factor: 2.0,
            is_primary: false,
        };
        let crop = logical_to_physical_crop(
            RectF64 {
                x: -100.0,
                y: 850.0,
                w: 200.0,
                h: 100.0,
            },
            &d,
            2880,
            1800,
        )
        .unwrap();
        assert_eq!(
            crop,
            CropRectU32 {
                x: 2680,
                y: 1700,
                width: 200,
                height: 100
            }
        );
    }

    #[test]
    fn rejects_empty_or_non_overlapping_selection() {
        let d = DisplayInfo {
            id: 1,
            x: 0.0,
            y: 0.0,
            width: 1440.0,
            height: 900.0,
            scale_factor: 2.0,
            is_primary: true,
        };
        assert!(logical_to_physical_crop(
            RectF64 {
                x: 1500.0,
                y: 100.0,
                w: 100.0,
                h: 100.0
            },
            &d,
            2880,
            1800
        )
        .is_err());
        assert!(logical_to_physical_crop(
            RectF64 {
                x: 10.0,
                y: 10.0,
                w: 0.0,
                h: 50.0
            },
            &d,
            2880,
            1800
        )
        .is_err());
    }

    #[test]
    fn handles_negative_width_or_height_drag_direction() {
        let d = DisplayInfo {
            id: 1,
            x: 0.0,
            y: 0.0,
            width: 1000.0,
            height: 600.0,
            scale_factor: 2.0,
            is_primary: true,
        };
        let crop = logical_to_physical_crop(
            RectF64 {
                x: 200.0,
                y: 150.0,
                w: -100.0,
                h: -50.0,
            },
            &d,
            2000,
            1200,
        )
        .unwrap();
        assert_eq!(
            crop,
            CropRectU32 {
                x: 200,
                y: 200,
                width: 200,
                height: 100
            }
        );
    }
}
