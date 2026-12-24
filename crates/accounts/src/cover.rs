//! A cover letter as it is sent: the AI writes the body only
//! (`drafting::Kind::Letter`, checked there), and the greeting, the name and
//! the contact details are put around it here, so they never go to a model.
//! `text` is what a form's text box gets, `pdf` the file for an upload.
//!
//! The PDF is one simple page (more when it has to be) in Helvetica, one of
//! the fonts every reader has, with real text in it: employers' systems read
//! it like any other.

use std::sync::LazyLock;

use regex::Regex;

use crate::profile::Profile;
use crate::{clean_line, clean_text, truncate_chars};

const PAGE_W: f32 = 612.0;
const PAGE_H: f32 = 792.0;
const MARGIN: f32 = 72.0;
const SIZE: f32 = 11.0;
const LEADING: f32 = 15.5;
const PARAGRAPH: f32 = 9.0;

/// Who the letter is from, out of the profile.
#[derive(Debug, Clone, Default)]
pub struct Sender {
    pub name: String,
    /// Email, phone, city: the line under the name.
    pub contact: String,
}

impl Sender {
    pub fn of(p: &Profile) -> Sender {
        let line = |s: &str| clean_line(truncate_chars(s, 200));
        let name = line(&format!(
            "{} {}",
            p.identity.first_name.trim(),
            p.identity.last_name.trim()
        ));
        let place = [&p.address.city, &p.address.state]
            .iter()
            .map(|s| line(s))
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(", ");
        let contact = [line(&p.contact.email), line(&p.contact.phone), place]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("  |  ");
        Sender { name, contact }
    }
}

#[derive(Debug, Clone)]
pub struct Letter<'a> {
    pub sender: &'a Sender,
    pub company: &'a str,
    /// As it's shown ("December 24, 2026").
    pub date: &'a str,
    pub body: &'a str,
}

static GREETING: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)^\s*(?:dear\b|hello\b|hi\b|to whom it may concern)[^\n.!?]{0,120}[,:]?\s*\n+")
        .expect("greeting pattern")
});
static SIGN_OFF: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?i)\n+\s*(?:sincerely|(?:best|kind|warm) regards|best|regards|respectfully|yours (?:truly|sincerely|faithfully)|thank you),?\s*(?:\n[\s\S]{0,120})?$",
    )
    .expect("sign-off pattern")
});

/// The body alone: a greeting or a sign-off the model added anyway is taken
/// off (they're put around it here).
pub fn body(raw: &str) -> String {
    let s = clean_text(raw);
    let s = GREETING.replace(&s, "");
    SIGN_OFF.replace(&s, "").trim().to_owned()
}

impl Letter<'_> {
    fn greeting(&self) -> String {
        let company = clean_line(self.company);
        if company.is_empty() {
            "Dear Hiring Team,".to_owned()
        } else {
            format!("Dear {company} Hiring Team,")
        }
    }

    /// The whole letter for a text box.
    pub fn text(&self) -> String {
        format!(
            "{}\n\n{}\n\nSincerely,\n{}",
            self.greeting(),
            self.body.trim(),
            self.sender.name
        )
        .trim_end()
        .to_owned()
    }

    pub fn pdf(&self) -> Vec<u8> {
        let mut p = Pages::default();
        p.line(&self.sender.name, Font::Bold, 16.0);
        p.gap(5.0);
        for l in wrap(&self.sender.contact, 9.5) {
            p.line(&l, Font::Plain, 9.5);
        }
        p.gap(22.0);
        for block in [self.date, &self.greeting()] {
            p.line(block, Font::Plain, SIZE);
            p.gap(PARAGRAPH);
        }
        for paragraph in self
            .body
            .split('\n')
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            for l in wrap(paragraph, SIZE) {
                p.line(&l, Font::Plain, SIZE);
            }
            p.gap(PARAGRAPH);
        }
        p.line("Sincerely,", Font::Plain, SIZE);
        p.line(&self.sender.name, Font::Plain, SIZE);
        p.finish()
    }
}

/// "Jane Doe - Cover Letter - Acme.pdf", safe as a file name everywhere.
pub fn file_name(name: &str, company: &str) -> String {
    let safe = |s: &str| {
        let s: String = s
            .chars()
            .map(|c| {
                if c.is_alphanumeric() || matches!(c, ' ' | '-' | '.' | '&' | ',') {
                    c
                } else {
                    ' '
                }
            })
            .collect();
        clean_line(truncate_chars(&s, 60))
            .trim_matches('.')
            .trim()
            .to_owned()
    };
    let parts: Vec<String> = [safe(name), "Cover Letter".to_owned(), safe(company)]
        .into_iter()
        .filter(|s| !s.is_empty())
        .collect();
    format!("{}.pdf", parts.join(" - "))
}

// ---------------------------------------------------------------------------
// The PDF

#[derive(Clone, Copy)]
enum Font {
    Plain,
    Bold,
}

/// Helvetica's widths for the characters from space to `~`, in thousandths
/// of the font size.
const WIDTHS: [u16; 95] = [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556,
    556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667,
    611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667,
    667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500,
    222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

fn width(s: &str, size: f32) -> f32 {
    let units: u32 = s
        .chars()
        .map(|c| match c as u32 {
            n @ 32..=126 => u32::from(WIDTHS[(n - 32) as usize]),
            // Dashes and accented capitals are wider than most letters.
            0x2014 => 1000,
            _ => 667,
        })
        .sum();
    units as f32 * size / 1000.0
}

fn wrap(s: &str, size: f32) -> Vec<String> {
    let max = PAGE_W - 2.0 * MARGIN;
    let mut out: Vec<String> = Vec::new();
    let mut line = String::new();
    for word in s.split_whitespace() {
        let next = if line.is_empty() {
            word.to_owned()
        } else {
            format!("{line} {word}")
        };
        if width(&next, size) > max && !line.is_empty() {
            out.push(std::mem::replace(&mut line, word.to_owned()));
        } else {
            line = next;
        }
    }
    if !line.is_empty() {
        out.push(line);
    }
    out
}

/// A character in the PDF's encoding (WinAnsi), or its nearest plain form.
fn win_ansi(c: char) -> u8 {
    match c {
        ' '..='~' | '\u{a1}'..='\u{ff}' => c as u32 as u8,
        '€' => 0x80,
        '‚' => 0x82,
        '„' => 0x84,
        '…' => 0x85,
        'Š' => 0x8a,
        'Œ' => 0x8c,
        'Ž' => 0x8e,
        '‘' => 0x91,
        '’' => 0x92,
        '“' => 0x93,
        '”' => 0x94,
        '•' => 0x95,
        '–' => 0x96,
        '—' => 0x97,
        '™' => 0x99,
        'š' => 0x9a,
        'œ' => 0x9c,
        'ž' => 0x9e,
        'Ÿ' => 0x9f,
        '\u{2010}'..='\u{2012}' | '\u{2212}' => b'-',
        c if c.is_whitespace() => b' ',
        _ => b'?',
    }
}

#[derive(Default)]
struct Pages {
    done: Vec<String>,
    now: String,
    y: f32,
}

impl Pages {
    fn line(&mut self, s: &str, font: Font, size: f32) {
        let step = size.max(SIZE) * LEADING / SIZE;
        if self.y == 0.0 {
            self.y = PAGE_H - MARGIN;
        } else if self.y - step < MARGIN {
            self.done.push(std::mem::take(&mut self.now));
            self.y = PAGE_H - MARGIN;
        }
        self.y -= step;
        let hex: String = s.chars().map(|c| format!("{:02X}", win_ansi(c))).collect();
        let name = match font {
            Font::Plain => "F1",
            Font::Bold => "F2",
        };
        self.now.push_str(&format!(
            "BT /{name} {size:.1} Tf {MARGIN:.1} {:.1} Td <{hex}> Tj ET\n",
            self.y
        ));
    }

    fn gap(&mut self, by: f32) {
        self.y -= by;
    }

    fn finish(mut self) -> Vec<u8> {
        self.done.push(self.now);
        let first_page = 5;
        let kids: Vec<String> = (0..self.done.len())
            .map(|i| format!("{} 0 R", first_page + i * 2))
            .collect();
        let mut objects = vec![
            "<< /Type /Catalog /Pages 2 0 R >>".to_owned(),
            format!(
                "<< /Type /Pages /Kids [{}] /Count {} >>",
                kids.join(" "),
                kids.len()
            ),
            font_object("Helvetica"),
            font_object("Helvetica-Bold"),
        ];
        for (i, content) in self.done.iter().enumerate() {
            objects.push(format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {PAGE_W} {PAGE_H}] /Contents {} 0 R \
                 /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> >>",
                first_page + i * 2 + 1
            ));
            objects.push(format!(
                "<< /Length {} >>\nstream\n{content}\nendstream",
                content.len() + 1
            ));
        }
        let mut pdf = b"%PDF-1.5\n".to_vec();
        let mut offsets = Vec::new();
        for (i, object) in objects.iter().enumerate() {
            offsets.push(pdf.len());
            pdf.extend(format!("{} 0 obj\n{object}\nendobj\n", i + 1).bytes());
        }
        let xref = pdf.len();
        pdf.extend(format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1).bytes());
        for at in offsets {
            pdf.extend(format!("{at:010} 00000 n \n").bytes());
        }
        pdf.extend(
            format!(
                "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n",
                objects.len() + 1
            )
            .bytes(),
        );
        pdf
    }
}

fn font_object(name: &str) -> String {
    format!("<< /Type /Font /Subtype /Type1 /BaseFont /{name} /Encoding /WinAnsiEncoding >>")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sender() -> Sender {
        let mut p = Profile::default();
        p.identity.first_name = "José".into();
        p.identity.last_name = "Doe".into();
        p.contact.email = "jose@example.com".into();
        p.contact.phone = "617-555-0100".into();
        p.address.city = "Boston".into();
        p.address.state = "MA".into();
        Sender::of(&p)
    }

    #[test]
    fn the_text_has_the_greeting_and_the_name_around_the_body() {
        let s = sender();
        let l = Letter {
            sender: &s,
            company: "Tailscale",
            date: "December 24, 2026",
            body: "First.\n\nSecond.",
        };
        assert_eq!(
            l.text(),
            "Dear Tailscale Hiring Team,\n\nFirst.\n\nSecond.\n\nSincerely,\nJosé Doe"
        );
        let nobody = Letter { company: " ", ..l };
        assert!(nobody.text().starts_with("Dear Hiring Team,\n"));
    }

    #[test]
    fn a_greeting_or_sign_off_the_model_added_goes() {
        for raw in [
            "Dear Hiring Manager,\n\nI build things.\n\nI'd love to talk.\n\nSincerely,\nJane Doe",
            "Hello Tailscale team,\nI build things.\n\nI'd love to talk.\n\nBest regards,\n[Name]",
            "I build things.\n\nI'd love to talk.",
        ] {
            assert_eq!(body(raw), "I build things.\n\nI'd love to talk.", "{raw}");
        }
        // Words that only look like one stay.
        assert_eq!(
            body("Dear to me is good tooling. I build it.\n\nThe best teams share it."),
            "Dear to me is good tooling. I build it.\n\nThe best teams share it."
        );
    }

    #[test]
    fn the_pdf_is_real_text_on_as_many_pages_as_it_needs() {
        let s = sender();
        let long =
            "Tooling that engineers trust is worth building — carefully, with “real” users. "
                .repeat(14);
        let read = |body: &str| {
            let l = Letter {
                sender: &s,
                company: "Tailscale",
                date: "December 24, 2026",
                body,
            };
            let pdf = l.pdf();
            let pages = String::from_utf8_lossy(&pdf)
                .matches("/Type /Page ")
                .count();
            (pages, pdf_extract::extract_text_from_mem(&pdf).unwrap())
        };
        let (pages, text) = read(&format!("{long}\n\nLast paragraph."));
        assert_eq!(pages, 1);
        let flat = text.split_whitespace().collect::<Vec<_>>().join(" ");
        for part in [
            "José Doe",
            "jose@example.com | 617-555-0100 | Boston, MA",
            "December 24, 2026",
            "Dear Tailscale Hiring Team,",
            "carefully, with “real” users.",
            "Last paragraph. Sincerely, José Doe",
        ] {
            assert!(flat.contains(part), "{part} in: {flat}");
        }
        assert!(read(&format!("{long}\n").repeat(6)).0 > 1);
    }

    #[test]
    fn lines_fit_between_the_margins() {
        let lines = wrap(&"wide words within margins ".repeat(30), SIZE);
        assert!(lines.len() > 3);
        assert!(
            lines
                .iter()
                .all(|l| width(l, SIZE) <= PAGE_W - 2.0 * MARGIN)
        );
    }

    #[test]
    fn file_names_are_safe() {
        assert_eq!(
            file_name("Jane Doe", "Tailscale"),
            "Jane Doe - Cover Letter - Tailscale.pdf"
        );
        assert_eq!(
            file_name("Jane/../Doe", "A\"B: C?"),
            "Jane .. Doe - Cover Letter - A B C.pdf"
        );
        assert_eq!(file_name("", ""), "Cover Letter.pdf");
    }
}
