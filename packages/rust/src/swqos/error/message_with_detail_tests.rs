use super::{connect::ConnectError, message_with_detail};
use crate::swqos::SwqosRegion;

#[test]
fn a_refusal_keeps_the_entrys_own_text_after_the_sdk_sentence() {
    let refusal = ConnectError::NotAllowlisted {
        region: SwqosRegion::London,
        identity: "identity".to_owned(),
        reason: "text from the entry".to_owned(),
    };
    let message = message_with_detail(&refusal);
    let sentence = refusal.to_string();
    assert!(message.starts_with(&sentence), "{message}");
    assert!(
        message.ends_with("Detail from the entry: text from the entry"),
        "{message}"
    );

    let other = ConnectError::AlpnMismatch {
        region: SwqosRegion::London,
    };
    assert_eq!(message_with_detail(&other), other.to_string());
}
