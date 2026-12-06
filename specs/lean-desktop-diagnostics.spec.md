# Reuse desktop diagnostic log records

Use the same log levels, structured error formatting and value redaction for desktop developer diagnostics and the existing diagnostic history. The process-local developer logger retains its input fields. The desktop process still validates framed Host records before accepting them and runs diagnostic export in a separate worker.

## Acceptance

- D01. Compile the desktop and verify that settings, recovery and tray commands still reach the existing diagnostic export handler.
- D02. Export a synthetic profile containing historical JSONL alongside current launch records. Check record order, redaction, skipped malformed records and the omission summary.
- D03. Verify framed process output cannot set history-only routing or provide structured evidence. Verify the worker reports errors, exits and timeouts, and subsequent exports can succeed.
- D04. Use the normal diagnostic export action in an isolated desktop build. Cancel the save dialog, open the action again and save a JSON file. Confirm the resulting file contains the expected diagnostic snapshot and historical records.

Compare production and test source line changes independently. Use tests with synthetic profiles and local fixtures.
