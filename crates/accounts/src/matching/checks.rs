//! Fit checks: facts about the job and the person that are the same for
//! every resume (sponsorship, restrictions, years asked for), so they are
//! shown beside the ranking instead of inside it.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Status {
    Ok,
    Warn,
    Block,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Check {
    pub kind: &'static str,
    pub status: Status,
    pub text: String,
}

/// What the checks read about the job, as the board stores it.
pub struct JobFacts<'a> {
    /// `YES`, `NO` or `UNKNOWN`.
    pub sponsorship: &'a str,
    /// One restriction code (`CITIZENSHIP`, `NO_SPONSORSHIP`…) or empty.
    pub restriction: &'a str,
    /// The minimum years asked for; negative when the posting doesn't say.
    pub yoe_min: i32,
    /// `US` or `DE`: which country's rules the restriction means.
    pub country: &'a str,
}

/// What the checks read about the person.
pub struct PersonFacts {
    /// Needs visa sponsorship now or later; `None` when the profile doesn't say.
    pub needs_sponsorship: Option<bool>,
    /// Years shown on the resume picked for this job.
    pub years: f32,
}

pub fn checks(job: &JobFacts<'_>, me: &PersonFacts) -> Vec<Check> {
    let mut out = Vec::new();
    let check = |kind, status, text: &str| Check {
        kind,
        status,
        text: text.to_owned(),
    };
    let needs = me.needs_sponsorship == Some(true);
    let germany = job.country == "DE";
    // On the Germany board the same codes mean German rules: a clearance is
    // the national security check (Sicherheitsüberprüfung), which defence
    // employers often limit to German or EU citizens, but not always.
    let restriction = if germany {
        match job.restriction {
            "CITIZENSHIP" => Some((Status::Block, "Requires a particular citizenship.")),
            "CLEARANCE" => Some((
                Status::Warn,
                "Needs a German security clearance: often limited to German or EU citizens.",
            )),
            "EXPORT_CONTROL" => Some((
                Status::Warn,
                "Export-controlled work: may be limited by nationality.",
            )),
            "GOVERNMENT" | "DEFENSE_EMPLOYER" => Some((
                Status::Warn,
                "A defence or government employer: roles often need German or EU citizenship.",
            )),
            "EXCLUDED_EMPLOYER" => Some((
                Status::Warn,
                "This employer doesn't hire visa holders for these roles.",
            )),
            "CLEARANCE_PREFERRED" => Some((Status::Warn, "A security clearance is preferred.")),
            "EXPORT_ADVISORY" => Some((Status::Warn, "Mentions export controls.")),
            _ => None,
        }
    } else {
        match job.restriction {
            "CITIZENSHIP" => Some((Status::Block, "Open to US citizens only.")),
            "CLEARANCE" => Some((Status::Block, "Needs a US security clearance.")),
            "EXPORT_CONTROL" => {
                Some((Status::Block, "Export-controlled: open to US persons only."))
            }
            "GOVERNMENT" => Some((
                Status::Warn,
                "A government role: these usually need US citizenship.",
            )),
            "DEFENSE_EMPLOYER" => Some((
                Status::Warn,
                "A defense employer: most roles need US citizenship.",
            )),
            "EXCLUDED_EMPLOYER" => Some((
                Status::Warn,
                "This employer doesn't hire visa holders for these roles.",
            )),
            "CLEARANCE_PREFERRED" => Some((Status::Warn, "A security clearance is preferred.")),
            "EXPORT_ADVISORY" => Some((
                Status::Warn,
                "Mentions export controls: may be limited to US persons.",
            )),
            _ => None,
        }
    };
    if let Some((status, text)) = restriction {
        out.push(check("restriction", status, text));
    }
    // In Germany, sponsorship is what the posting itself says (the collect's
    // sponsorship-de.js), not the US H-1B filings.
    if needs && germany {
        let (status, text) = match (job.sponsorship, job.restriction) {
            (_, "NO_SPONSORSHIP") | ("NO", _) => (
                Status::Block,
                "Won't sponsor a visa or asks for an existing work permit, and your profile says you need sponsorship.",
            ),
            ("YES", _) => (Status::Ok, "Offers visa sponsorship or relocation help."),
            _ => (
                Status::Warn,
                "Doesn't say whether it helps with a visa or work permit.",
            ),
        };
        out.push(check("sponsorship", status, text));
    } else if needs {
        let sponsorship = match (job.sponsorship, job.restriction) {
            (_, "NO_SPONSORSHIP") | ("NO", _) => Some((
                Status::Block,
                "Doesn't sponsor visas, and your profile says you need sponsorship.",
            )),
            ("YES", _) => Some((Status::Ok, "Sponsors visas.")),
            _ => Some((Status::Warn, "Doesn't say whether it sponsors visas.")),
        };
        if let Some((status, text)) = sponsorship {
            out.push(check("sponsorship", status, text));
        }
    }
    if job.yoe_min >= 0 {
        let years = (me.years * 10.0).round() / 10.0;
        let asked = job.yoe_min;
        let (status, text) = if me.years + 0.25 >= asked as f32 {
            (
                Status::Ok,
                format!("Asks for {asked}+ years; this resume shows about {years}."),
            )
        } else {
            (
                Status::Warn,
                format!("Asks for {asked}+ years; this resume shows about {years}."),
            )
        };
        out.push(Check {
            kind: "years",
            status,
            text,
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn job<'a>(sponsorship: &'a str, restriction: &'a str, yoe_min: i32) -> JobFacts<'a> {
        JobFacts {
            sponsorship,
            restriction,
            yoe_min,
            country: "US",
        }
    }

    fn statuses(c: &[Check]) -> Vec<(&str, Status)> {
        c.iter().map(|c| (c.kind, c.status)).collect()
    }

    #[test]
    fn sponsorship_only_when_needed() {
        let needs = PersonFacts {
            needs_sponsorship: Some(true),
            years: 1.0,
        };
        let fine = PersonFacts {
            needs_sponsorship: Some(false),
            years: 1.0,
        };
        assert_eq!(
            statuses(&checks(&job("YES", "", -1), &needs)),
            [("sponsorship", Status::Ok)]
        );
        assert_eq!(
            statuses(&checks(&job("UNKNOWN", "NO_SPONSORSHIP", -1), &needs)),
            [("sponsorship", Status::Block)]
        );
        assert_eq!(
            statuses(&checks(&job("UNKNOWN", "", -1), &needs)),
            [("sponsorship", Status::Warn)]
        );
        assert!(checks(&job("NO", "", -1), &fine).is_empty());
    }

    #[test]
    fn restrictions_and_years() {
        let me = PersonFacts {
            needs_sponsorship: None,
            years: 0.9,
        };
        let c = checks(&job("YES", "CITIZENSHIP", 2), &me);
        assert_eq!(
            statuses(&c),
            [("restriction", Status::Block), ("years", Status::Warn)]
        );
        assert!(c[1].text.contains("2+ years") && c[1].text.contains("0.9"));
        assert_eq!(
            statuses(&checks(&job("YES", "", 1), &me)),
            [("years", Status::Ok)]
        );
    }
}
