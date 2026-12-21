use super::*;
use crate::config::*;
use crate::ticket::*;
use rustls::pki_types::PrivateKeyDer;

#[test]
fn rejects_invalid_pem_cleanly() {
    let err = TlsStore::from_pem(b"not a cert", b"not a key", vec![]).unwrap_err();
    assert!(matches!(err, TlsError::InvalidCertChain));
}

#[test]
fn shared_ticket_keys_round_trip_across_workers() {
    let key = [0x42u8; 48];
    let worker_a = SharedKeyTicketer::from_bytes(&key).unwrap();
    let worker_b = SharedKeyTicketer::from_bytes(&key).unwrap();
    let mut ticket = worker_a.encrypt(b"session-state-payload").unwrap();
    assert_eq!(worker_b.decrypt(&ticket).unwrap(), b"session-state-payload");
    let last = ticket.len() - 1;
    ticket[last] ^= 0xff;
    assert!(worker_b.decrypt(&ticket).is_none());
}

#[test]
fn a_ticket_older_than_its_lifetime_is_refused_even_under_a_current_key() {
    let ticketer = SharedKeyTicketer::from_bytes(&[0x33u8; 48]).unwrap();
    let now = unix_secs();
    let lifetime = u64::from(TICKET_LIFETIME_SECS);
    let fresh = ticketer.seal(now, b"state").unwrap();
    assert_eq!(ticketer.decrypt(&fresh).as_deref(), Some(&b"state"[..]));
    let edge = ticketer.seal(now - lifetime + 5, b"state").unwrap();
    assert!(ticketer.decrypt(&edge).is_some());
    let stale = ticketer.seal(now - lifetime - 5, b"state").unwrap();
    assert!(ticketer.decrypt(&stale).is_none());
}

#[test]
fn rotated_ticket_keys_keep_old_tickets_valid_until_retired() {
    let old = [0x11u8; 48];
    let new = [0x22u8; 48];
    let before = SharedKeyTicketer::from_bytes(&old).unwrap();
    let ticket = before.encrypt(b"resume me").unwrap();

    // New key first, old one still listed: new tickets use the new key, old ones still open.
    let ring = [new.as_slice(), old.as_slice()].concat();
    let rotating = SharedKeyTicketer::from_bytes(&ring).unwrap();
    assert_eq!(rotating.decrypt(&ticket).unwrap(), b"resume me");
    let fresh = rotating.encrypt(b"fresh").unwrap();
    assert_eq!(fresh[..16], new[..16]);

    // A worker that has not rotated yet cannot open the new ticket; one that retired the old key
    // can no longer open old tickets.
    assert!(before.decrypt(&fresh).is_none());
    let retired = SharedKeyTicketer::from_bytes(&new).unwrap();
    assert!(retired.decrypt(&ticket).is_none());
    assert_eq!(retired.decrypt(&fresh).unwrap(), b"fresh");
}

#[test]
fn malformed_ticket_key_material_is_refused() {
    for bad in [vec![], vec![1u8; 47], vec![1u8; 49], vec![1u8; 96]] {
        assert!(
            matches!(
                SharedKeyTicketer::from_bytes(&bad),
                Err(TlsError::InvalidTicketKeys)
            ),
            "{} bytes",
            bad.len()
        );
    }
    // Two entries that share a name (here, identical) are ambiguous.
    let twin = [[0x33u8; 48], [0x33u8; 48]].concat();
    assert!(SharedKeyTicketer::from_bytes(&twin).is_err());
}

#[test]
fn tls_policy_validation_rejects_bad_versions_ciphers_curves_and_ca() {
    assert!(matches!(
        resolve_protocol_versions(Some("TLSv1.3"), Some("TLSv1.2")),
        Err(TlsError::InvalidProtocolVersion(_))
    ));
    assert!(matches!(
        resolve_protocol_versions(Some("SSLv3"), None),
        Err(TlsError::InvalidProtocolVersion(_))
    ));
    assert!(matches!(
        resolve_cipher_suites(Some("RC4-MD5"), None),
        Err(TlsError::InvalidCipherSuite(_))
    ));
    let suites = resolve_cipher_suites(Some("TLS_AES_256_GCM_SHA384"), None)
        .unwrap()
        .unwrap();
    assert_eq!(suites.len(), 1);
    assert!(matches!(
        resolve_kx_groups(Some("secp192r1")),
        Err(TlsError::InvalidEcdhCurve(_))
    ));
    assert_eq!(
        resolve_kx_groups(Some("X25519:P-256"))
            .unwrap()
            .unwrap()
            .len(),
        2
    );
    assert!(matches!(
        parse_ca_store(b"not a pem"),
        Err(TlsError::InvalidCaCerts)
    ));
    assert!(matches!(
        parse_crls(b"not a crl"),
        Err(TlsError::InvalidCrl)
    ));
}

#[test]
fn shared_ticket_keys_are_bound_to_security_policy() {
    let key = [0x55u8; 48];
    let policy_a = [0x01u8; 32];
    let policy_b = [0x02u8; 32];
    let a1 = SharedKeyTicketer::from_bytes_with_policy(&key, policy_a).unwrap();
    let a2 = SharedKeyTicketer::from_bytes_with_policy(&key, policy_a).unwrap();
    let b1 = SharedKeyTicketer::from_bytes_with_policy(&key, policy_b).unwrap();

    let ticket = a1.encrypt(b"session-state").unwrap();
    assert_eq!(a2.decrypt(&ticket).as_deref(), Some(&b"session-state"[..]));
    // Same key bytes under a different auth/CRL policy must reject the old ticket.
    assert!(b1.decrypt(&ticket).is_none());
}

#[test]
fn cipher_exclusions_expand_group_selectors_and_reject_unknown() {
    let tls13_only = resolve_cipher_suites(Some("TLSv1.3:TLSv1.2:!TLSv1.2"), None)
        .unwrap()
        .unwrap();
    assert_eq!(tls13_only.len(), 3);
    assert!(tls13_only.iter().all(|s| {
        matches!(
            s.suite(),
            rustls::CipherSuite::TLS13_AES_256_GCM_SHA384
                | rustls::CipherSuite::TLS13_AES_128_GCM_SHA256
                | rustls::CipherSuite::TLS13_CHACHA20_POLY1305_SHA256
        )
    }));
    assert!(matches!(
        resolve_cipher_suites(Some("DEFAULT:!UNKNOWN"), None),
        Err(TlsError::InvalidCipherSuite(_))
    ));
}

#[test]
fn reload_pem_override_preserves_mtls_and_ticket_keys_policy() {
    let base = TlsInput {
        cert_file: Some("old-cert.pem".to_owned()),
        key_file: Some("old-key.pem".to_owned()),
        ca_pem: Some(b"ca-bytes".to_vec()),
        crl_pem: Some(b"crl-bytes".to_vec()),
        request_cert: true,
        reject_unauthorized: true,
        min_version: Some("TLSv1.2".to_owned()),
        max_version: Some("TLSv1.3".to_owned()),
        ciphers: Some("TLSv1.3:TLSv1.2".to_owned()),
        ecdh_curve: Some("X25519:P-256".to_owned()),
        alpn_protocols: vec![b"h2".to_vec()],
        ticket_keys: Some(vec![0x77u8; 48]),
        ..Default::default()
    };
    let next = input_with_pem_override(&base, b"new-cert", b"new-key", vec![b"http/1.1".to_vec()]);
    assert_eq!(next.cert_pem.as_deref(), Some(&b"new-cert"[..]));
    assert_eq!(next.key_pem.as_deref(), Some(&b"new-key"[..]));
    assert!(next.cert_file.is_none());
    assert!(next.key_file.is_none());
    assert_eq!(next.ca_pem, base.ca_pem);
    assert_eq!(next.crl_pem, base.crl_pem);
    assert!(next.request_cert);
    assert!(next.reject_unauthorized);
    assert_eq!(next.min_version, base.min_version);
    assert_eq!(next.max_version, base.max_version);
    assert_eq!(next.ciphers, base.ciphers);
    assert_eq!(next.ecdh_curve, base.ecdh_curve);
    assert_eq!(next.ticket_keys, base.ticket_keys);
    assert_eq!(next.alpn_protocols, vec![b"http/1.1".to_vec()]);
}

#[test]
fn pem_object_parsing_handles_mixed_sections_and_malformed_inputs() {
    // `parse_crls` skips non-CRL PEM blocks and decodes `X509 CRL` sections.
    let mixed = b"-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n\
-----BEGIN X509 CRL-----\nBAUG\n-----END X509 CRL-----\n";
    let crls = parse_crls(mixed).unwrap();
    assert_eq!(crls.len(), 1);
    assert_eq!(crls[0].as_ref(), &[4, 5, 6]);

    // Only non-CRL PEM blocks -> still rejected as missing CRL.
    let cert_only = b"-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n";
    assert!(matches!(parse_crls(cert_only), Err(TlsError::InvalidCrl)));

    // Truncated PEM section (missing END marker) -> rejected cleanly.
    let truncated = b"-----BEGIN X509 CRL-----\nBAUG\n";
    assert!(matches!(parse_crls(truncated), Err(TlsError::InvalidCrl)));
    assert!(matches!(
        parse_ca_store(b"-----BEGIN CERTIFICATE-----\nAQID\n"),
        Err(TlsError::InvalidCaCerts)
    ));
}

#[test]
fn private_key_pem_supports_pkcs1_pkcs8_sec1_and_rejects_missing_or_malformed() {
    let pkcs1 = parse_private_key(
        b"-----BEGIN RSA PRIVATE KEY-----\nAQID\n-----END RSA PRIVATE KEY-----\n",
    )
    .unwrap();
    assert!(matches!(pkcs1, PrivateKeyDer::Pkcs1(_)));
    assert_eq!(pkcs1.secret_der(), &[1, 2, 3]);

    let pkcs8 =
        parse_private_key(b"-----BEGIN PRIVATE KEY-----\nBAUG\n-----END PRIVATE KEY-----\n")
            .unwrap();
    assert!(matches!(pkcs8, PrivateKeyDer::Pkcs8(_)));
    assert_eq!(pkcs8.secret_der(), &[4, 5, 6]);

    let sec1 =
        parse_private_key(b"-----BEGIN EC PRIVATE KEY-----\nBwgJ\n-----END EC PRIVATE KEY-----\n")
            .unwrap();
    assert!(matches!(sec1, PrivateKeyDer::Sec1(_)));
    assert_eq!(sec1.secret_der(), &[7, 8, 9]);

    // Leading non-key PEM sections are skipped until a supported private key block.
    let cert_then_key = b"-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n\
-----BEGIN PRIVATE KEY-----\nBAUG\n-----END PRIVATE KEY-----\n";
    assert!(matches!(
        parse_private_key(cert_then_key),
        Ok(PrivateKeyDer::Pkcs8(_))
    ));

    // Missing key block (empty or cert-only) -> InvalidPrivateKey.
    assert!(matches!(
        parse_private_key(b""),
        Err(TlsError::InvalidPrivateKey)
    ));
    assert!(matches!(
        parse_private_key(b"-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n"),
        Err(TlsError::InvalidPrivateKey)
    ));

    // Malformed PEM (missing END marker / invalid base64) -> InvalidPrivateKey.
    assert!(matches!(
        parse_private_key(b"-----BEGIN PRIVATE KEY-----\nBAUG\n"),
        Err(TlsError::InvalidPrivateKey)
    ));
    assert!(matches!(
        parse_private_key(b"-----BEGIN PRIVATE KEY-----\n!!!\n-----END PRIVATE KEY-----\n"),
        Err(TlsError::InvalidPrivateKey)
    ));

    // `TlsStore::from_pem` reaches `parse_private_key` after parsing certificates.
    let valid_cert_block = b"-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n";
    assert!(matches!(
        TlsStore::from_pem(valid_cert_block, b"not a key", vec![]),
        Err(TlsError::InvalidPrivateKey)
    ));
}

#[test]
fn sni_server_name_normalization_matches_exact_and_single_label_wildcard() {
    assert_eq!(
        normalize_server_name("Example.COM.").unwrap(),
        "example.com"
    );
    assert_eq!(
        normalize_server_name("*.Example.com").unwrap(),
        "*.example.com"
    );
    assert!(matches!(
        normalize_server_name(""),
        Err(TlsError::InvalidServerName(_))
    ));
    assert!(matches!(
        normalize_server_name("*.localhost"),
        Err(TlsError::InvalidServerName(_))
    ));
    assert!(matches!(
        normalize_server_name("*.*.example.com"),
        Err(TlsError::InvalidServerName(_))
    ));
    for bad in ["a!b.example.com", "-foo.example.com", "foo-.example.com"] {
        assert!(matches!(
            normalize_server_name(bad),
            Err(TlsError::InvalidServerName(_))
        ));
    }
    assert_eq!(
        normalize_server_name("good-host.example.com").unwrap(),
        "good-host.example.com"
    );
    assert!(matches!(
        normalize_server_name(".example.com"),
        Err(TlsError::InvalidServerName(_))
    ));
    assert!(matches!(
        normalize_server_name("*..example.com"),
        Err(TlsError::InvalidServerName(_))
    ));
    assert!(matches!(
        normalize_server_name("foo..bar"),
        Err(TlsError::InvalidServerName(_))
    ));
    assert!(matches!(
        normalize_server_name("example.com.."),
        Err(TlsError::InvalidServerName(_))
    ));
}

#[test]
fn allowed_signature_schemes_includes_ml_dsa_in_tls13_only() {
    use rustls::crypto::aws_lc_rs as tls_aws_lc_rs;
    use rustls::version::{TLS12, TLS13};
    use rustls::SignatureScheme;

    let tls13_schemes = allowed_signature_schemes(&[&TLS13], tls_aws_lc_rs::DEFAULT_CIPHER_SUITES);
    for scheme in [
        SignatureScheme::ML_DSA_44,
        SignatureScheme::ML_DSA_65,
        SignatureScheme::ML_DSA_87,
    ] {
        assert!(
            tls13_schemes.contains(&scheme),
            "missing {scheme:?} in TLS 1.3"
        );
    }

    let tls12_schemes = allowed_signature_schemes(&[&TLS12], tls_aws_lc_rs::DEFAULT_CIPHER_SUITES);
    for scheme in [
        SignatureScheme::ML_DSA_44,
        SignatureScheme::ML_DSA_65,
        SignatureScheme::ML_DSA_87,
    ] {
        assert!(
            !tls12_schemes.contains(&scheme),
            "unexpected {scheme:?} in TLS 1.2"
        );
    }
}
