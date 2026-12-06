# Attachment reading
The camera captures a raster image using the browser's file picker. Parsers extract
text in the browser. They do not upload the attachment, filename, macros, or
document metadata. The user previews and edits the extracted text, explicitly
adds it to the question input, then uses the existing ask button. That button
sends the visible question text to the existing Smart Study AI service.

## Formats
- Images: JPG/JPEG/JFIF, PNG, WebP, BMP, GIF (first frame), AVIF, HEIC/HEIF,
  TIFF and ICO as supported by the browser's image decoder. If a phone cannot
  decode the file, convert to JPG/PNG. OCR reads printed Arabic and English;
  handwriting and math symbols may be misread. Always review the preview.
- PDF (selectable text; limited local OCR for scanned pages).
- Word: DOC (97–2003), DOCX, DOCM, RTF, ODT.
- Excel: XLS, XLSX, XLSM, XLSB, ODS. Formula code and macros are not executed.
- Presentation: PPT (97–2003), PPTX, PPTM, ODP.
- Plain data/text: TXT, CSV, TSV, MD, HTML/HTM (text only), XML, JSON, LOG.

## Limits
18 MiB per attachment; 6,000 characters in the combined question.
PDF extraction reads up to the first 20 pages, including OCR for up to two
image-only pages. Archive parsing limits uncompressed data and entry count.
For old binary files only main document/slide text is sought; formatting,
embedded content, and protected or damaged files are not supported.
The first use may need internet to download parser/OCR assets and language models.
Those pinned asset requests do not carry attachment contents.
Before rollout, test camera capture, file selection, refresh from an installed
icon, and one read from each core format on Android Chrome and iPhone Safari.
