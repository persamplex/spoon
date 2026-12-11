# Spoon Chrome Extension 0.1.0

Load this directory using chrome://extensions → Developer mode → Load unpacked.

The connection is explicitly simulated. No network requests are made. Settings are local. Open an HTTP(S) page and use the popup to inspect, pick, find, read, fill or click elements. Reopen the popup after picking. Escape cancels picking.

The executor exposes generic tab and DOM commands and sequential batch execution. No site-specific logic, routing, retries or recovery. DOM watches emit local runtime messages for future transport integration; they expire after 60 seconds. Browser-restricted pages are unsupported. No automated runtime tests have been run.
