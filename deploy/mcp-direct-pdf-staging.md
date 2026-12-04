# MCP direct PDF upload on staging

The proof of concept is disabled by default. It runs only when the API identifies as staging, the existing AWS S3 settings are configured, and `MCP_S3_PDF_UPLOAD_ENABLED=true`. The PDF widget uses the existing upload ticket and falls back to ChatGPT file transfer or the ShelfMerch browser upload. It does not create or fund a wallet.

Before enabling, verify that the existing bucket keeps `mcp-staging/` objects private, including through any configured public base URL or CDN. Use an expiring lifecycle for only that prefix. If bucket versioning is enabled, include noncurrent versions in the cleanup. Keep objects until the presigned grant expires so the no-overwrite condition remains effective. No bucket, policy, CORS, or lifecycle changes are applied by the code.

Have the staging operator review CORS on the existing bucket. Allow the exact ChatGPT widget iframe origin observed on staging, the `PUT` method, and the `Content-Type` and `If-None-Match` request headers. The browser supplies the signed Content-Length. The widget CSP permits only the configured S3 origin for the direct request. Keep existing CORS rules for other consumers.

A headless Chrome test sent a native `File` to a cross-origin loopback endpoint using the widget's XHR headers. Chrome supplied the matching byte length without JavaScript setting the header. The preflight requested only `content-type` and `if-none-match`. This test used no S3 credentials and does not verify behavior inside the live ChatGPT iframe.

Test with a synthetic PDF in the live staging widget. Confirm the signed PUT and preflight succeed, progress appears, and the original ShelfMerch ticket reaches `ready` only after verification. Test the existing fallback with the direct path disabled. Leave the wallet workflow at document upload.
