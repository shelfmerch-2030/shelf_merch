# Send Points direct spreadsheet upload on staging

Set `APP_ENV=staging`, `MCP_S3_POINTS_IMPORT_ENABLED=true`, `MCP_PRIVATE_S3_BUCKET=shelfmerch-mcp-private` and `MCP_PRIVATE_S3_REGION=ap-south-1` after checking the staging prerequisites below. The flag defaults to `false` and is independent of the wallet PDF flag.

- Keep Block Public Access enabled. The API principal needs `s3:PutObject` and `s3:GetObject` for `arn:aws:s3:::shelfmerch-mcp-private/mcp-staging/*/points-import/*`. Scope access to temporary import objects. No bucket listing, object deletion, or ACL permissions are needed. Where applicable, use the private bucket's KMS permissions for `kms:GenerateDataKey` and `kms:Decrypt`.
- The existing one-day lifecycle rule for `mcp-staging/` covers the import prefix. If versioning is enabled, confirm the rule also expires noncurrent versions under that prefix.
- Confirm CORS permits `PUT` from the active Send Points iframe origin with the `Content-Type` and `If-None-Match` request headers. The browser supplies the signed `Content-Length`. The Send Points widget allows connections only to the configured private bucket origin for the upload.
- Keep `MCP_OPENAI_AZURE_FILE_ACCOUNTS` and all other ChatGPT fallback URL checks as configured. The direct route bypasses the ChatGPT download step. A fallback attempt from an unapproved Azure account still fails the hostname policy.

Use a synthetic spreadsheet to check the staging widget after deployment. Verify the filename and counts appear after upload and that the widget stops at the employee preview. Import previews do not create employees, campaigns, or points transfers.
