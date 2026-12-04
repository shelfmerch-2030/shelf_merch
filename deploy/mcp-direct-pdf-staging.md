# MCP direct PDF upload on staging

The proof of concept is disabled by default. Enable on staging only with `APP_ENV=staging`, `MCP_S3_PDF_UPLOAD_ENABLED=true`, `MCP_PRIVATE_S3_BUCKET=shelfmerch-mcp-private`, and `MCP_PRIVATE_S3_REGION=ap-south-1`. The existing public asset settings are separate. While enabled, the ChatGPT and browser PDF fallback paths use private storage too. A missing private bucket or a bucket matching the public asset bucket fails closed. Document upload does not create or fund a wallet.

Keep Block Public Access enabled on `shelfmerch-mcp-private` and verify no CDN or other public origin serves it. The wallet retains an opaque reference to the validated PDF. A company admin in the same workspace can download it through the authenticated wallet endpoint.

The API principal needs `s3:PutObject` and `s3:GetObject` for `arn:aws:s3:::shelfmerch-mcp-private/mcp-staging/*/wallet-pdf/*/*.pdf` and `arn:aws:s3:::shelfmerch-mcp-private/mcp-private/*/wallet-pdf/*.pdf`. The upload flow does not require bucket listing, object deletion, or ACL changes. If the bucket uses a customer-managed KMS key, verify `kms:GenerateDataKey` and `kms:Decrypt` for that key.

Expire objects under `mcp-staging/` after one day. If versioning is enabled, also expire noncurrent versions under that prefix. Scope temporary cleanup to `mcp-staging/` so it preserves verified wallet PDFs under `mcp-private/`. No bucket, policy, CORS, or lifecycle changes are applied by the code.

Have the staging operator review CORS on the private bucket. Allow the exact ChatGPT widget iframe origin observed on staging, the `PUT` method, and the `Content-Type` and `If-None-Match` request headers. No expose headers are needed. The browser supplies the signed Content-Length. The widget CSP permits only `https://shelfmerch-mcp-private.s3.ap-south-1.amazonaws.com` for the direct request with the configuration above. Keep existing CORS rules for other consumers.

A headless Chrome test sent a native `File` to a cross-origin loopback endpoint using the widget's XHR headers. Chrome supplied the matching byte length without JavaScript setting the header. The preflight requested only `content-type` and `if-none-match`. This test used no S3 credentials and does not verify behavior inside the live ChatGPT iframe.

Test with a synthetic PDF in the live staging widget. Confirm the signed PUT and preflight succeed, progress appears, and the original ShelfMerch ticket reaches `ready` only after verification. Test the existing fallback with the direct path disabled. Leave the wallet workflow at document upload.
