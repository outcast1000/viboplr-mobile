// Mobile's own (not copied from the desktop): the plugins' last answers, kept
// so a screen draws them on its first frame and asks again in the background
// (issue #12, part 1). The information tabs have their own store
// (`information_values`); this holds the rest: the Continue card's session
// and the Now Playing lines, each answer with the time it was fetched.
use super::*;

/// The most answers kept per kind; the oldest fetched go first.
pub const PLUGIN_ANSWERS_MAX_PER_KIND: i64 = 2000;

impl Database {
    /// The table, created when missing. Runs at every open.
    pub(super) fn ensure_plugin_answers(&self) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS plugin_answers (
                kind       TEXT NOT NULL,
                key        TEXT NOT NULL,
                value      TEXT NOT NULL,
                fetched_at INTEGER NOT NULL,
                PRIMARY KEY (kind, key)
            );
            CREATE INDEX IF NOT EXISTS idx_plugin_answers_age ON plugin_answers(kind, fetched_at);",
        )
    }

    /// The answers kept for these keys: `(key, value, fetched_at)`, in no
    /// particular order; a key with none is left out.
    pub fn plugin_answers_get(&self, kind: &str, keys: &[String]) -> SqlResult<Vec<(String, String, i64)>> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn.prepare_cached("SELECT key, value, fetched_at FROM plugin_answers WHERE kind = ?1 AND key = ?2")?;
        let mut out = Vec::new();
        for key in keys {
            if let Some(row) = stmt
                .query_row(params![kind, key], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
                .optional()?
            {
                out.push(row);
            }
        }
        Ok(out)
    }

    /// Keep an answer (replacing the one before), then drop the kind's
    /// oldest past `PLUGIN_ANSWERS_MAX_PER_KIND`.
    pub fn plugin_answers_put(&self, kind: &str, key: &str, value: &str, fetched_at: i64) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO plugin_answers (kind, key, value, fetched_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT(kind, key) DO UPDATE SET value = excluded.value, fetched_at = excluded.fetched_at",
            params![kind, key, value, fetched_at],
        )?;
        conn.execute(
            "DELETE FROM plugin_answers WHERE kind = ?1 AND key NOT IN (
                SELECT key FROM plugin_answers WHERE kind = ?1 ORDER BY fetched_at DESC, key LIMIT ?2
             )",
            params![kind, PLUGIN_ANSWERS_MAX_PER_KIND],
        )?;
        Ok(())
    }

    pub fn plugin_answers_delete(&self, kind: &str, key: &str) -> SqlResult<()> {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM plugin_answers WHERE kind = ?1 AND key = ?2", params![kind, key])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_answer_is_kept_replaced_and_forgotten() {
        let db = Database::new_in_memory().unwrap();
        let keys = vec!["a".to_string(), "b".to_string()];
        assert!(db.plugin_answers_get("np_line", &keys).unwrap().is_empty());

        db.plugin_answers_put("np_line", "a", "\"one\"", 100).unwrap();
        db.plugin_answers_put("np_line", "a", "\"two\"", 200).unwrap();
        db.plugin_answers_put("continuity", "a", "{}", 300).unwrap();
        assert_eq!(db.plugin_answers_get("np_line", &keys).unwrap(), vec![("a".to_string(), "\"two\"".to_string(), 200)]);

        db.plugin_answers_delete("np_line", "a").unwrap();
        assert!(db.plugin_answers_get("np_line", &keys).unwrap().is_empty());
        // Another kind's answer under the same key stays.
        assert_eq!(db.plugin_answers_get("continuity", &keys).unwrap().len(), 1);
    }

    #[test]
    fn the_oldest_answers_go_past_the_limit() {
        let db = Database::new_in_memory().unwrap();
        let n = PLUGIN_ANSWERS_MAX_PER_KIND;
        for i in 0..=n {
            db.plugin_answers_put("np_line", &format!("k{i}"), "1", i).unwrap();
        }
        db.plugin_answers_put("continuity", "session", "{}", -1).unwrap();
        let first = db.plugin_answers_get("np_line", &["k0".to_string(), "k1".to_string(), format!("k{n}")]).unwrap();
        let kept: Vec<_> = first.iter().map(|r| r.0.as_str()).collect();
        assert!(!kept.contains(&"k0"), "the oldest went");
        assert!(kept.contains(&"k1") && kept.contains(&format!("k{n}").as_str()));
        // The limit is per kind: an old answer of another kind stays.
        assert_eq!(db.plugin_answers_get("continuity", &["session".to_string()]).unwrap().len(), 1);
    }
}
