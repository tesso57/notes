# Pi session notes

A Pi extension that asks the current agent to record context, decisions, and open questions for future discussions or development. By default, it requests an update after a response finishes and keeps one note per session.

## Installation

You need Pi and Node.js 22.19.0 or later. Check out the repository and run the following in your project.

```sh
pi install -l /path/to/notes
```

`-l` registers the extension locally for the project. Run `/reload` in Pi or restart Pi. After a conversation turn, the extension asks the agent to write to `.pi/_notes/<session_id>/note.md`. Run `/note` to request a save immediately.

## Search existing notes

Start Pi with the same `GUARD_OPENAI_API_KEY` environment variable used by guard. Ask, for example, “Find the authentication decision in previous notes.” The `search_notes` tool searches Markdown under the project's `.pi/_notes` and returns up to five excerpts with filenames and line numbers. Factory and additional notes are included when stored under this directory. Configuring another destination, including the old `_notes/` path, does not expand the search. The tool skips symbolic links.

Search sends note text and your query to OpenAI's `text-embedding-3-large` and incurs API charges. Check what is in the notes before searching because any secrets in the text are sent too. The tool splits notes at Markdown ATX headings (`#`) and breaks long sections into chunks of up to 1,200 characters, preferring whole lines. It ranks chunks by cosine similarity to the query. Relevance can vary.

The extension caches note vectors and the vectors for the 1,000 most recent queries in `.pi/_notes/.notes-search-cache.json` across Pi restarts. Queries match exactly after trimming surrounding whitespace. Reusing a query refreshes its recency. The next search reflects edited or deleted notes. If the cache contains all needed vectors, the search works without a key or API call. Repeating the same query with unchanged notes leaves the cache file untouched. Deleting the cache causes new API requests and charges on the next search.

The cache stores hashes and vectors instead of the original text, but these can still reveal information about the contents. The file is created with owner-only read/write permissions. Keep it out of shared files and Git. Concurrent Pi searches can overwrite each other's cache, so some vectors may need to be fetched again.

## Configure the destination

Starting at the launch directory, the extension uses the nearest ancestor containing a note configuration or `.git` as the project root. If neither is found, it uses the parent of the nearest `.pi` directory, then the launch directory as a final fallback. The search excludes global settings in the home directory. Existing `_notes` files stay in place. Specify the old path explicitly to continue appending there.

Set a path including the filename in the project's `.pi/notes.json`.

```json
{
  "path": "../shared-notes/{sessionId}.md"
}
```

`{sessionId}` expands to the current session ID. Relative paths resolve against the project root. Absolute paths and `~/` also work. Without `{sessionId}`, multiple sessions update the same file.

`PI_NOTES_PATH` accepts the same syntax. The extension uses a nonempty environment variable first, then the configuration file, then the default. If the selected configuration file is invalid, it reports an error before requesting a save.

```sh
PI_NOTES_PATH="/path/to/notes/{sessionId}.md" pi
```

## Additional notes

Specify filenames and the topics to record in the project's `.pi/notes-extra.json`.

```json
{
  "documents": [
    { "path": "_notes/{sessionId}/decisions.md", "description": "Decisions and their rationale" },
    { "path": "_notes/{sessionId}/handoff.md", "description": "Handoff notes for the next person" }
  ]
}
```

Only `/note` asks the model to create or update additional notes, and only when there is relevant content. The regular session note also receives automatic requests after completed responses. Additional notes use the same path resolution, overlap checks, and preservation rules as regular notes. An invalid configuration or overlap with a session or Factory destination prevents the entire manual request and triggers a notification.

## Software Factory records

Add `"factory": {}` to the project's `.pi/notes.json` to keep separate plan, review, and learnings records. Alongside `note.md`, the model is asked to update only categories with relevant content at the following paths. The older `.pi/notes-factory.json` is still supported. Where both specify Factory settings, `notes.json` takes precedence.

```text
.pi/_notes/<session_id>/factory/plan.md
.pi/_notes/<session_id>/factory/review.md
.pi/_notes/<session_id>/factory/learnings.md
```

Set a destination for each category independently. Unspecified categories use the defaults above. Factory settings do not affect the regular note's `path` or `PI_NOTES_PATH`.

```json
{
  "plan": "../shared-notes/{sessionId}/plan.md",
  "review": "../shared-notes/{sessionId}/review.md",
  "learnings": "../shared-notes/{sessionId}/learnings.md"
}
```

As with regular notes, relative paths resolve from the project root. Absolute paths, `~/`, and `{sessionId}` are supported. Overlapping resolved destinations, including the session note, or invalid Factory settings cause an error before any save request. Checks include symbolic links to nonexistent targets and hard links to existing files. Files or links changed after the check can still introduce overlaps.

Factory files are eligible for updates only on `/note`. The model is instructed to read existing files and preserve context and attribution. Classification and saving depend on the model, and files are updated separately.

In a parent/child handoff, include relevant absolute paths, the revision, and open issues in the task. The child should return its results and sources so the parent can update its own records. Separate worktrees resolve relative paths and configuration against their own project roots. Pass child settings, files, and results explicitly. Use separate destinations per session and let the parent combine the results to avoid lost concurrent updates.

## How recording works

- The model is asked to append new information with a timestamp and source, preserving earlier entries. When there is nothing new, the timestamp stays unchanged. A clearly delimited summary at the top may be updated to reflect the current state. Existing body text is preserved.
- Automatic recording runs after a completed response. Interrupted runs and the note-writing turn itself do not trigger it.
- The model uses ordinary file tools and the instructions in [procedure.md](procedure.md). Notes are summaries. Their contents and successful persistence depend on the model and tools. Failed saves are not retried automatically.
- Recording adds a model run, with associated time and cost. Successful tool calls during recording are hidden from the current display but remain in history and can reappear after resuming a session.
- The procedure instructs the model to omit credentials and unnecessary personal information. Notes can still contain sensitive conversation content, session paths, or working directories. Restrict access and review notes before sharing or committing them.
- At session start, a `guard:trust-dir` event reports the session note's parent directory. Each save request reports the parent directories of its destinations. The guard implementation and configuration determine the resulting permissions.

## Tests

```sh
npm ci
npm run typecheck
npm test
npm run check:package
```

Development uses Node.js 26 from `.nvmrc`. CI also covers the minimum supported 22.19.0 release and the 24 and 26 series. Tests exercise commands, events, destination resolution, and save requests and file tools in a Pi session with a fake model. They do not evaluate live model note quality or integration with guard.
