// Copyright (C) 2026 luoqingci
// SPDX-License-Identifier: GPL-3.0-only
// 附加条款（第 7 条）：见 ADDITIONAL-TERMS.md

//! 同一批次的三张译名表。

use std::collections::HashMap;

use serde::Deserialize;

#[derive(Debug, Default, Deserialize)]
pub(super) struct Tables {
    pub(super) names: HashMap<String, String>,
    pub(super) aliases: HashMap<String, String>,
    pub(super) categories: HashMap<String, String>,
}

impl Tables {
    pub(super) fn valid(&self) -> bool {
        [&self.names, &self.aliases, &self.categories]
            .into_iter()
            .all(|table| {
                !table.is_empty()
                    && table
                        .iter()
                        .all(|(k, v)| !k.trim().is_empty() && !v.trim().is_empty())
            })
    }
}
