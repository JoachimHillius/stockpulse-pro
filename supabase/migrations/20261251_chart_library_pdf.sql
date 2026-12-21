-- Charts / Library accepts PDFs as well as pictures (STEP 295).
-- NOT applied by Claude: reviewed first, then run in the SQL Editor. The page works before and after: until this is run, a PDF upload is refused by the bucket.
--
-- Only the bucket's two limits change: PDFs are allowed and the size limit goes from 10 MB to 20 MB.
-- The bucket stays PRIVATE. No storage policy, no table and no row security is touched: each signed-in user still sees and changes only their own folder.

update storage.buckets
  set allowed_mime_types = array['image/png','image/jpeg','image/webp','application/pdf'],
      file_size_limit = 20971520
where id = 'chart-examples';
