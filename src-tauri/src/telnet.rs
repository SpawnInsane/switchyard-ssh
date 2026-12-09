//! Minimal Telnet (RFC 854/857/858/1073/1079/1091) client negotiation.
//!
//! Switchyard drives SSH through the system OpenSSH client, so Telnet and Raw
//! TCP are implemented here: a byte pipe with the option negotiation a network
//! device expects (terminal type and window size in particular).

pub const IAC: u8 = 255;
const DONT: u8 = 254;
const DO: u8 = 253;
const WONT: u8 = 252;
const WILL: u8 = 251;
const SB: u8 = 250;
const SE: u8 = 240;

const OPT_ECHO: u8 = 1;
const OPT_SGA: u8 = 3;
const OPT_TTYPE: u8 = 24;
const OPT_NAWS: u8 = 31;

const TTYPE_IS: u8 = 0;
const TTYPE_SEND: u8 = 1;

#[derive(Clone, Copy, PartialEq, Eq)]
enum State {
    Data,
    Iac,
    Negotiate(u8),
    Sub,
    SubIac,
}

/// Incremental Telnet codec. Feed it everything read from the socket; it
/// returns payload bytes only and queues negotiation replies for the caller to
/// write back.
pub struct TelnetCodec {
    term: String,
    cols: u16,
    rows: u16,
    state: State,
    sub: Vec<u8>,
    responses: Vec<u8>,
    naws_agreed: bool,
}

impl TelnetCodec {
    pub fn new(term: &str, cols: u16, rows: u16) -> Self {
        let mut codec = Self {
            term: term.to_owned(),
            cols,
            rows,
            state: State::Data,
            sub: Vec::new(),
            responses: Vec::new(),
            naws_agreed: false,
        };
        // We will do suppress-go-ahead, terminal type and window size.
        for option in [OPT_SGA, OPT_TTYPE, OPT_NAWS] {
            codec.queue(&[IAC, WILL, option]);
        }
        codec.queue(&[IAC, DO, OPT_SGA]);
        codec.queue(&[IAC, DO, OPT_ECHO]);
        codec
    }

    pub fn feed(&mut self, input: &[u8]) -> Vec<u8> {
        let mut data = Vec::with_capacity(input.len());
        for &byte in input {
            self.step(byte, &mut data);
        }
        data
    }

    pub fn take_responses(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.responses)
    }

    /// Tell the peer the window changed. Only meaningful after NAWS was agreed.
    pub fn resize(&mut self, cols: u16, rows: u16) -> Vec<u8> {
        self.cols = cols;
        self.rows = rows;
        if self.naws_agreed {
            self.naws()
        } else {
            Vec::new()
        }
    }

    fn step(&mut self, byte: u8, out: &mut Vec<u8>) {
        match self.state {
            State::Data => {
                if byte == IAC {
                    self.state = State::Iac;
                } else {
                    out.push(byte);
                }
            }
            State::Iac => match byte {
                IAC => {
                    out.push(IAC);
                    self.state = State::Data;
                }
                WILL | WONT | DO | DONT => self.state = State::Negotiate(byte),
                SB => {
                    self.sub.clear();
                    self.state = State::Sub;
                }
                _ => self.state = State::Data,
            },
            State::Negotiate(verb) => {
                self.negotiate(verb, byte);
                self.state = State::Data;
            }
            State::Sub => {
                if byte == IAC {
                    self.state = State::SubIac;
                } else {
                    self.sub.push(byte);
                }
            }
            State::SubIac => match byte {
                IAC => {
                    self.sub.push(IAC);
                    self.state = State::Sub;
                }
                SE => {
                    self.subnegotiate();
                    self.state = State::Data;
                }
                _ => self.state = State::Data,
            },
        }
    }

    fn negotiate(&mut self, verb: u8, option: u8) {
        match (verb, option) {
            (WILL, OPT_SGA) => self.queue(&[IAC, DO, OPT_SGA]),
            (WILL, _) => self.queue(&[IAC, DONT, option]),
            (DO, OPT_SGA) => self.queue(&[IAC, WILL, OPT_SGA]),
            (DO, OPT_TTYPE) | (DO, OPT_NAWS) => {
                self.queue(&[IAC, WILL, option]);
                if option == OPT_NAWS {
                    self.naws_agreed = true;
                    let size = self.naws();
                    self.responses.extend_from_slice(&size);
                }
            }
            (DO, _) => self.queue(&[IAC, WONT, option]),
            _ => {}
        }
    }

    fn subnegotiate(&mut self) {
        let Some((&option, rest)) = self.sub.split_first() else {
            return;
        };
        if option == OPT_TTYPE && rest.first() == Some(&TTYPE_SEND) {
            self.queue(&[IAC, SB, OPT_TTYPE, TTYPE_IS]);
            self.responses.extend_from_slice(self.term.as_bytes());
            self.queue(&[IAC, SE]);
        }
    }

    fn naws(&mut self) -> Vec<u8> {
        let cols = self.cols.max(1);
        let rows = self.rows.max(1);
        let mut frame = vec![IAC, SB, OPT_NAWS];
        for byte in [
            (cols >> 8) as u8,
            cols as u8,
            (rows >> 8) as u8,
            rows as u8,
        ] {
            frame.push(byte);
            if byte == IAC {
                frame.push(IAC);
            }
        }
        frame.extend_from_slice(&[IAC, SE]);
        frame
    }

    fn queue(&mut self, bytes: &[u8]) {
        self.responses.extend_from_slice(bytes);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn passes_plain_data_and_collapses_escaped_iac() {
        let mut codec = TelnetCodec::new("xterm-256color", 80, 24);
        let _ = codec.take_responses();
        assert_eq!(codec.feed(b"show version\r\n"), b"show version\r\n");
        assert_eq!(codec.feed(&[0x41, IAC, IAC, 0x42]), vec![0x41, 0xFF, 0x42]);
    }

    #[test]
    fn answers_terminal_type_and_window_size() {
        let mut codec = TelnetCodec::new("vt220", 132, 32);
        let opening = codec.take_responses();
        assert!(opening.windows(3).any(|window| window == [IAC, WILL, OPT_TTYPE]));
        assert!(opening.windows(3).any(|window| window == [IAC, WILL, OPT_NAWS]));

        assert_eq!(codec.feed(&[IAC, DO, OPT_TTYPE]), Vec::<u8>::new());
        assert_eq!(codec.take_responses(), vec![IAC, WILL, OPT_TTYPE]);
        assert_eq!(
            codec.feed(&[IAC, SB, OPT_TTYPE, TTYPE_SEND, IAC, SE]),
            Vec::<u8>::new()
        );
        let reply = codec.take_responses();
        assert_eq!(reply[..4], [IAC, SB, OPT_TTYPE, TTYPE_IS]);
        assert!(reply.windows(5).any(|window| window == b"vt220"));

        assert_eq!(codec.feed(&[IAC, DO, OPT_NAWS]), Vec::<u8>::new());
        let naws = codec.take_responses();
        assert!(
            naws.windows(9)
                .any(|window| window == [IAC, SB, OPT_NAWS, 0, 132, 0, 32, IAC, SE])
        );
    }

    #[test]
    fn refuses_options_it_does_not_implement() {
        let mut codec = TelnetCodec::new("xterm", 80, 24);
        let _ = codec.take_responses();
        assert_eq!(codec.feed(&[IAC, WILL, OPT_ECHO]), Vec::<u8>::new());
        assert_eq!(codec.take_responses(), vec![IAC, DONT, OPT_ECHO]);
        assert_eq!(codec.feed(&[IAC, DO, 39]), Vec::<u8>::new());
        assert_eq!(codec.take_responses(), vec![IAC, WONT, 39]);
        assert_eq!(codec.feed(&[IAC, WILL, OPT_SGA]), Vec::<u8>::new());
        assert_eq!(codec.take_responses(), vec![IAC, DO, OPT_SGA]);
    }

    #[test]
    fn handles_negotiation_split_across_reads() {
        let mut codec = TelnetCodec::new("xterm", 80, 24);
        let _ = codec.take_responses();
        assert_eq!(codec.feed(&[b'a', IAC]), b"a");
        assert!(codec.feed(&[DO]).is_empty());
        assert!(codec.feed(&[OPT_TTYPE]).is_empty());
        assert_eq!(codec.take_responses(), vec![IAC, WILL, OPT_TTYPE]);
    }

    #[test]
    fn resize_only_sends_frame_after_negotiation() {
        let mut codec = TelnetCodec::new("xterm", 80, 24);
        let _ = codec.take_responses();
        assert!(codec.resize(100, 40).is_empty());
        codec.feed(&[IAC, DO, OPT_NAWS]);
        let _ = codec.take_responses();
        let frame = codec.resize(100, 40);
        assert_eq!(frame[..9], [IAC, SB, OPT_NAWS, 0, 100, 0, 40, IAC, SE]);
    }
}
