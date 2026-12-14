//! Book categories. Tax rates and the line coupons depend on them.

/// The category of a book.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Category {
    Fiction,
    Nonfiction,
    Children,
    Comics,
    Textbook,
}

impl Category {
    pub const ALL: [Category; 5] = [
        Category::Fiction,
        Category::Nonfiction,
        Category::Children,
        Category::Comics,
        Category::Textbook,
    ];

    /// The name requests use, such as `fiction`.
    pub fn code(self) -> &'static str {
        match self {
            Category::Fiction => "fiction",
            Category::Nonfiction => "nonfiction",
            Category::Children => "children",
            Category::Comics => "comics",
            Category::Textbook => "textbook",
        }
    }

    /// The category with this name (exact, case-sensitive).
    pub fn parse(code: &str) -> Option<Category> {
        Category::ALL.into_iter().find(|category| category.code() == code)
    }
}
