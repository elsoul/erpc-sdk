//! What a request prints before it is sent.

use std::fmt;

/// Names the methods of a request and says how to send it. The URL, the key, and what the
/// caller passed are not in it, because a program may write it to a log.
pub(crate) fn print_unsent<'a>(
    formatter: &mut fmt::Formatter<'_>,
    request: &str,
    methods: impl IntoIterator<Item = &'a str>,
) -> fmt::Result {
    let mut names = Vec::new();
    for method in methods {
        let name = format!("{method:?}");
        if names.contains(&name) {
            continue;
        }
        if names.len() == 3 {
            names.push("...".to_owned());
            break;
        }
        names.push(name);
    }
    let names = if names.is_empty() {
        "it".to_owned()
    } else {
        names.join(", ")
    };
    write!(formatter, "<{request}: await .send() to send {names}>")
}
