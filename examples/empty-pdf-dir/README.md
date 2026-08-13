This is just a placeholder directory so `docker compose up` doesn't fail
to mount a volume when `PDF_LIBRARY_PATH` isn't set in your `.env`.

If you want to serve a PDF library (rulebooks, handouts) at `/pdf/`,
set `PDF_LIBRARY_PATH` in your `.env` to point at your own folder instead.
