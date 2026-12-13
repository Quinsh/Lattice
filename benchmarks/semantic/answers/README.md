# Finding the answer among related notes

A reminder can be a useful result even when another note answers the question. This diagnostic checks how much that distinction matters. One reviewer wrote a synthetic English Space of 32 short notes with 16 questions and eight exact lookup controls. Each question has one direct answer and a related reminder or detail that lacks the answer. The [texts and judgments](direct.mjs) were [hashed](direct.sha) before the trial.

The reviewer used a disposable Chromium instance at cb5e931 with local MiniLM and local-hybrid-v2 in separate contexts. Each note used a date and a one-based numeric suffix. The actual engine ranked each query against the full Space. For comparison, the same running backend embedded the query again and scored raw cosine against the same document vectors. Every result was retained. No title promotion applied. The comparison isolates lexical ranking within one revision. It cannot estimate a difference between app versions.

| First result and top-five checks | MiniLM cosine → hybrid | Fallback cosine → hybrid |
| --- | ---: | ---: |
| Direct answer or its related note first | 16 → 16/16 | 16 → 16/16 |
| Direct answer first | 7 → 6/16 | 3 → 3/16 |
| Direct answer among first five | 16 → 16/16 | 11 → 12/16 |
| Exact lookup target first | 8 → 8/8 | 6 → 7/8 |

For the sourdough question, lexical ranking moved a shopping reminder ahead of the recipe with MiniLM. The same recipe moved from ninth to third on fallback. Both changes matter to someone looking for the quantity of flour. The broader first-result measure misses both.

The reviewer deliberately wrote reminders that echo the questions. The sample tests an assumption about relevance. It gives no estimate of how often people search this way, and some users may genuinely want the reminder. No ranking weights were selected from this trial.

Run `node score.mjs` to check the judgment digest and recompute the counts from [all recorded ranks](ranks.json) without invoking a model. Each rank list uses one-based note numbers in query order.
