//! Times PdfDocument::open and render_png_sized over every page.
//! Usage: cargo run --release --example render_bench -- <libpdfium> <deck.pdf> [max_side] [passes]
use presenter_core::{PdfDocument, init_pdfium};
use std::{path::Path, time::Instant};

fn main() {
    let a: Vec<String> = std::env::args().collect();
    init_pdfium(Path::new(&a[1])).unwrap();
    let side: u32 = a.get(3).map_or(1920, |s| s.parse().unwrap());
    let passes: usize = a.get(4).map_or(1, |s| s.parse().unwrap());
    let t = Instant::now();
    let doc = PdfDocument::open(Path::new(&a[2])).unwrap();
    println!(
        "open_ms {:.1} pages {}",
        t.elapsed().as_secs_f64() * 1e3,
        doc.pages()
    );
    let mut ms = Vec::new();
    let mut bytes = 0usize;
    for _ in 0..passes {
        for p in 1..=doc.pages() {
            let t = Instant::now();
            bytes += std::hint::black_box(doc.render_png_sized(p, side).unwrap()).len();
            ms.push(t.elapsed().as_secs_f64() * 1e3);
        }
    }
    ms.sort_by(f64::total_cmp);
    let q = |f: f64| ms[((ms.len() - 1) as f64 * f) as usize];
    println!("png_mb {:.1}", bytes as f64 / 1e6);
    println!(
        "render_ms n {} p50 {:.1} p90 {:.1} max {:.1} total {:.0}",
        ms.len(),
        q(0.5),
        q(0.9),
        q(1.0),
        ms.iter().sum::<f64>()
    );
}
