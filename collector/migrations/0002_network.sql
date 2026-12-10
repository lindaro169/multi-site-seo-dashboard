-- 访客所属网络（Cloudflare 免费提供的 ASN 与运营商名称，不是 IP），用于识别机房流量
ALTER TABLE page_events ADD COLUMN asn INTEGER NOT NULL DEFAULT 0;
ALTER TABLE page_events ADD COLUMN as_org TEXT NOT NULL DEFAULT '';
ALTER TABLE page_events ADD COLUMN is_datacenter INTEGER NOT NULL DEFAULT 0;
