use ratatui::style::Color;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum Theme {
    Nord,
    Dracula,
    #[serde(rename = "cursor-dark")]
    CursorDark,
    Black,
    White,
    #[default]
    #[serde(rename = "lucent-orng", other)]
    LucentOrange,
}

pub const THEMES: [Theme; 6] = [
    Theme::LucentOrange,
    Theme::Black,
    Theme::Nord,
    Theme::Dracula,
    Theme::CursorDark,
    Theme::White,
];

#[derive(Clone, Copy)]
pub struct Palette {
    pub base: Color,
    pub raised: Color,
    pub selected: Color,
    pub text: Color,
    pub muted: Color,
    pub primary: Color,
    pub secondary: Color,
    pub warning: Color,
}

impl Theme {
    pub fn label(self) -> &'static str {
        match self {
            Self::LucentOrange => "Lucent Orange",
            Self::Nord => "Nord",
            Self::Dracula => "Dracula",
            Self::CursorDark => "Cursor Dark",
            Self::Black => "Black",
            Self::White => "White",
        }
    }

    pub fn palette(self) -> Palette {
        let rgb = Color::from_u32;
        match self {
            // OpenCode's lucent-orng accents on opaque surfaces. Increase
            // contrast for secondary text, including on the selection row.
            Self::LucentOrange => Palette {
                base: rgb(0x100e0d),
                raised: rgb(0x221813),
                selected: rgb(0x40251a),
                text: rgb(0xfff7f1),
                muted: rgb(0xbeada4),
                primary: rgb(0xec5b2b),
                secondary: rgb(0xee7948),
                warning: rgb(0xe06c75),
            },
            Self::Nord => Palette {
                base: rgb(0x2e3440),
                raised: rgb(0x3b4252),
                selected: rgb(0x434c5e),
                text: rgb(0xeceff4),
                muted: rgb(0x9aa5b8),
                primary: rgb(0x88c0d0),
                secondary: rgb(0x8fbcbb),
                warning: rgb(0xebcb8b),
            },
            Self::Dracula => Palette {
                base: rgb(0x282a36),
                raised: rgb(0x343746),
                selected: rgb(0x44475a),
                text: rgb(0xf8f8f2),
                muted: rgb(0x9ca4c4),
                primary: rgb(0xbd93f9),
                secondary: rgb(0xff79c6),
                warning: rgb(0xf1fa8c),
            },
            Self::CursorDark => Palette {
                base: rgb(0x181818),
                raised: rgb(0x222222),
                selected: rgb(0x2c2c2c),
                text: rgb(0xe4e4e4),
                muted: rgb(0x9a9aa2),
                primary: rgb(0x4f8ff7),
                secondary: rgb(0x6aa2ff),
                warning: rgb(0xcca700),
            },
            Self::Black => Palette {
                base: rgb(0x000000),
                raised: rgb(0x141414),
                selected: rgb(0x303030),
                text: rgb(0xf5f5f5),
                muted: rgb(0xa8a8a8),
                primary: rgb(0xffffff),
                secondary: rgb(0xd4d4d4),
                warning: rgb(0xffffff),
            },
            Self::White => Palette {
                base: rgb(0xffffff),
                raised: rgb(0xf3f3f3),
                selected: rgb(0xdddddd),
                text: rgb(0x181818),
                muted: rgb(0x595959),
                primary: rgb(0x000000),
                secondary: rgb(0x333333),
                warning: rgb(0x000000),
            },
        }
    }
}
