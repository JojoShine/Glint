use image::{ImageFormat, RgbaImage};
use serde::{Deserialize, Serialize};
use std::io::Cursor;

pub const DEFAULT_MAX_HEIGHT_PX: u32 = 16_000;
pub const MAX_LONGSHOT_BYTES: usize = 128 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum OverlapMatch {
    NoProgress,
    Shifted(u32),
    LowConfidence,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LongshotStatus {
    pub frame_count: usize,
    pub total_height: u32,
    pub stopped: bool,
    pub needs_overlap: bool,
    pub stopped_reason: Option<String>,
}

fn row_diff_normalized(a: &RgbaImage, row_a: u32, b: &RgbaImage, row_b: u32, stride_x: u32) -> f64 {
    let w = a.width();
    let mut sum: u64 = 0;
    let mut samples: u64 = 0;
    let mut x = 0;
    while x < w {
        let pa = a.get_pixel(x, row_a);
        let pb = b.get_pixel(x, row_b);
        sum += pa[0].abs_diff(pb[0]) as u64
            + pa[1].abs_diff(pb[1]) as u64
            + pa[2].abs_diff(pb[2]) as u64;
        samples += 3;
        x += stride_x;
    }
    if samples == 0 {
        0.0
    } else {
        (sum as f64) / ((samples * 255) as f64)
    }
}

fn detect_vertical_shift(prev: &RgbaImage, next: &RgbaImage) -> OverlapMatch {
    if prev.width() != next.width() || prev.width() == 0 || prev.height() == 0 || next.height() == 0
    {
        return OverlapMatch::LowConfidence;
    }

    let stride_x = (prev.width() / 64).max(1);
    let min_h = prev.height().min(next.height());
    // Check every row before treating a frame as stationary. A regular
    // sample grid can land entirely in the gaps between lines of text.
    let zero_diff = (0..min_h)
        .map(|row| row_diff_normalized(prev, row, next, row, stride_x))
        .sum::<f64>()
        / min_h as f64;
    if zero_diff < 0.001 {
        return OverlapMatch::NoProgress;
    }

    // Compare both directions. A small upward correction must not be mistaken
    // for a large forward jump to a similar line farther down the page.
    let min_overlap = (min_h / 6).max(4);
    let mut best = OverlapMatch::LowConfidence;
    let mut best_diff = (zero_diff * 0.6).min(0.055);
    for shift in 1..=min_h.saturating_sub(min_overlap) {
        let overlap = min_h - shift;
        let step = (overlap / 24).max(1);
        for (a, b, forward) in [(prev, next, true), (next, prev, false)] {
            let diff = |row| row_diff_normalized(a, shift + row, b, row, stride_x);
            let mut sampled = 0.0;
            let limit = best_diff * overlap.div_ceil(step) as f64;
            for row in (0..overlap).step_by(step as usize) {
                sampled += diff(row);
                if sampled >= limit {
                    break;
                }
            }
            if sampled >= limit {
                continue;
            }
            // Validate promising offsets across the full overlap before appending.
            let avg = (0..overlap).map(diff).sum::<f64>() / overlap as f64;
            if avg < best_diff {
                best_diff = avg;
                best = if forward {
                    OverlapMatch::Shifted(shift)
                } else {
                    OverlapMatch::NoProgress
                };
                if avg == 0.0 {
                    return best;
                }
            }
        }
    }
    best
}

pub struct LongshotSession {
    max_height_px: u32,
    needs_overlap: bool,
    frame_count: usize,
    width: u32,
    total_height: u32,
    stitched_rows: Vec<u8>,
    last_frame: Option<RgbaImage>,
    stopped_reason: Option<String>,
}

impl LongshotSession {
    pub fn new(max_height_px: u32) -> Self {
        Self {
            max_height_px: max_height_px.max(1),
            needs_overlap: false,
            frame_count: 0,
            width: 0,
            total_height: 0,
            stitched_rows: Vec::new(),
            last_frame: None,
            stopped_reason: None,
        }
    }

    pub fn status(&self) -> LongshotStatus {
        LongshotStatus {
            frame_count: self.frame_count,
            total_height: self.total_height,
            stopped: self.stopped_reason.is_some(),
            needs_overlap: self.needs_overlap,
            stopped_reason: self.stopped_reason.clone(),
        }
    }

    pub fn push_frame(&mut self, frame: RgbaImage) -> LongshotStatus {
        if self.stopped_reason.is_some() {
            return self.status();
        }
        self.needs_overlap = false;

        if let Some(ref prev) = self.last_frame {
            if frame.width() != self.width {
                self.stopped_reason = Some("width_mismatch".to_string());
                return self.status();
            }
            let shift = match detect_vertical_shift(prev, &frame) {
                OverlapMatch::NoProgress => return self.status(),
                OverlapMatch::LowConfidence => {
                    self.needs_overlap = true;
                    return self.status();
                }
                OverlapMatch::Shifted(s) => s,
            };

            let new_rows = shift.min(frame.height());
            let src_start_row = frame.height() - new_rows;
            let row_bytes = (self.width as usize) * 4;
            let max_rows_by_mem = if row_bytes > 0 {
                (MAX_LONGSHOT_BYTES.saturating_sub(self.stitched_rows.len()) / row_bytes) as u32
            } else {
                0
            };
            let budget = self
                .max_height_px
                .saturating_sub(self.total_height)
                .min(max_rows_by_mem);
            if budget == 0 {
                self.stopped_reason = Some("max_height".to_string());
                return self.status();
            }

            let rows_to_append = new_rows.min(budget);
            let start_byte = (src_start_row as usize) * row_bytes;
            let end_byte = ((src_start_row + rows_to_append) as usize) * row_bytes;
            self.stitched_rows
                .extend_from_slice(&frame.as_raw()[start_byte..end_byte]);
            self.total_height += rows_to_append;
            self.frame_count += 1;
            self.last_frame = Some(frame);

            if rows_to_append < new_rows || self.total_height >= self.max_height_px {
                self.stopped_reason = Some("max_height".to_string());
            }
        } else {
            self.width = frame.width();
            let rows_to_take = frame.height().min(self.max_height_px);
            let row_bytes = (self.width as usize) * 4;
            let end_byte = (rows_to_take as usize) * row_bytes;
            self.stitched_rows
                .extend_from_slice(&frame.as_raw()[..end_byte]);
            self.total_height = rows_to_take;
            self.frame_count = 1;
            if rows_to_take < frame.height() || self.total_height >= self.max_height_px {
                self.stopped_reason = Some("max_height".to_string());
            }
            self.last_frame = Some(frame);
        }

        self.status()
    }

    pub fn into_png(self) -> Result<Vec<u8>, String> {
        if self.width == 0 || self.total_height == 0 {
            return Err("no longshot frames captured".to_string());
        }
        let img = RgbaImage::from_raw(self.width, self.total_height, self.stitched_rows)
            .ok_or_else(|| "failed to assemble stitched RGBA buffer".to_string())?;
        let mut cursor = Cursor::new(Vec::new());
        img.write_to(&mut cursor, ImageFormat::Png)
            .map_err(|e| format!("failed to encode stitched PNG: {e}"))?;
        Ok(cursor.into_inner())
    }

    #[cfg(test)]
    pub fn stitch_png(&self) -> Result<Vec<u8>, String> {
        if self.width == 0 || self.total_height == 0 {
            return Err("no longshot frames captured".to_string());
        }
        let img = RgbaImage::from_raw(self.width, self.total_height, self.stitched_rows.clone())
            .ok_or_else(|| "failed to assemble stitched RGBA buffer".to_string())?;
        let mut cursor = Cursor::new(Vec::new());
        img.write_to(&mut cursor, ImageFormat::Png)
            .map_err(|e| format!("failed to encode stitched PNG: {e}"))?;
        Ok(cursor.into_inner())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    fn synthetic_doc_frame(width: u32, start_y: u32, height: u32) -> RgbaImage {
        let mut img = RgbaImage::new(width, height);
        for y in 0..height {
            let gy = start_y + y;
            for x in 0..width {
                let r = ((gy * 19 + x * 3) % 256) as u8;
                let g = ((gy * 41 + x * 5) % 256) as u8;
                let b = ((gy * 67 + x * 7) % 256) as u8;
                img.put_pixel(x, y, Rgba([r, g, b, 255]));
            }
        }
        img
    }

    #[test]
    fn pauses_and_resumes_without_duplicate_rows() {
        let mut sess = LongshotSession::new(DEFAULT_MAX_HEIGHT_PX);
        let s1 = sess.push_frame(synthetic_doc_frame(40, 0, 60));
        assert!(!s1.stopped);
        assert_eq!(s1.total_height, 60);

        let s2 = sess.push_frame(synthetic_doc_frame(40, 25, 60));
        assert!(!s2.stopped);
        assert_eq!(s2.total_height, 85);

        let s3 = sess.push_frame(synthetic_doc_frame(40, 25, 60));
        assert!(!s3.stopped);
        assert_eq!(s3.frame_count, 2);
        assert_eq!(s3.total_height, 85);

        let resumed = sess.push_frame(synthetic_doc_frame(40, 42, 60));
        assert_eq!(resumed.total_height, 102);
        let png = sess.stitch_png().unwrap();
        let decoded = image::load_from_memory(&png).unwrap();
        assert_eq!(decoded.width(), 40);
        assert_eq!(decoded.to_rgba8(), synthetic_doc_frame(40, 0, 102));
    }

    #[test]
    fn reverse_scroll_does_not_append_or_lose_the_last_good_frame() {
        let mut s = LongshotSession::new(DEFAULT_MAX_HEIGHT_PX);
        for y in [0, 20, 18, 13, 20, 37, 37, 43] {
            s.push_frame(synthetic_doc_frame(60, y, 100));
        }
        assert_eq!(s.status().total_height, 143);
        assert!(!s.status().stopped);
        assert!(!s.status().needs_overlap);
        let png = s.into_png().unwrap();
        assert_eq!(
            image::load_from_memory(&png).unwrap().to_rgba8(),
            synthetic_doc_frame(60, 0, 143)
        );
    }

    #[test]
    fn continuous_small_scrolls_are_bounded_by_image_size_not_event_count() {
        let mut session = LongshotSession::new(DEFAULT_MAX_HEIGHT_PX);
        for y in 0..120 {
            session.push_frame(synthetic_doc_frame(40, y, 60));
        }
        assert_eq!(session.status().total_height, 179);
        assert!(!session.status().stopped);
    }

    #[test]
    fn repeated_line_spacing_does_not_hide_small_scrolls() {
        let doc = RgbaImage::from_fn(240, 670, |x, y| {
            let ink = (6..16).contains(&(y % 24)) && x < 45 + (y / 24 * 37) % 160;
            if ink {
                Rgba([25, 25, 25, 255])
            } else {
                Rgba([255; 4])
            }
        });
        let mut session = LongshotSession::new(DEFAULT_MAX_HEIGHT_PX);
        for top in [0, 2, 7, 27, 32, 73, 94] {
            let frame = image::imageops::crop_imm(&doc, 0, top, 240, 576).to_image();
            assert_eq!(session.push_frame(frame).total_height, top + 576);
        }
        assert_eq!(session.stitched_rows, doc.into_raw());
    }

    #[test]
    fn enforces_max_height_guard() {
        let mut sess = LongshotSession::new(100);
        sess.push_frame(synthetic_doc_frame(32, 0, 60));
        let st = sess.push_frame(synthetic_doc_frame(32, 50, 60));
        assert!(st.stopped);
        assert_eq!(st.stopped_reason.as_deref(), Some("max_height"));
        assert!(st.total_height <= 100);
    }

    #[test]
    fn skips_unmatched_frames_and_can_recover() {
        let mut sess = LongshotSession::new(DEFAULT_MAX_HEIGHT_PX);
        let bright = RgbaImage::from_pixel(32, 40, Rgba([240, 240, 240, 255]));
        sess.push_frame(synthetic_doc_frame(32, 0, 40));
        let st = sess.push_frame(bright);
        assert!(!st.stopped);
        assert!(st.needs_overlap);
        assert_eq!(st.total_height, 40);
        let recovered = sess.push_frame(synthetic_doc_frame(32, 14, 40));
        assert_eq!(recovered.total_height, 54);
        assert!(!recovered.needs_overlap);
    }
}
