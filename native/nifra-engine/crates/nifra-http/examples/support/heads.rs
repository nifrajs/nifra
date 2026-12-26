//! Request heads shared by the parser benchmark and the differential test.

pub const ALL: &[(&str, &[u8])] = &[
    ("get", b"GET / HTTP/1.1\r\nHost: 127.0.0.1:3000\r\n\r\n"),
    (
        "post",
        b"POST /user HTTP/1.1\r\nHost: 127.0.0.1:3000\r\nContent-Type: text/plain\r\nContent-Length: 0\r\n\r\n",
    ),
    (
        "browser",
        b"GET /user/12345678?q=abc HTTP/1.1\r\nHost: example.com\r\nUser-Agent: Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36\r\nAccept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8\r\nAccept-Language: en-US,en;q=0.9\r\nAccept-Encoding: gzip, deflate, br\r\nCookie: session=abcdef0123456789abcdef0123456789; theme=dark\r\n\r\n",
    ),
];
