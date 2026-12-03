CREATE TABLE IF NOT EXISTS sales_itineraries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    created_by UUID REFERENCES users(id) ON DELETE SET NULL,
    title VARCHAR(200) NOT NULL,
    destinations TEXT[] NOT NULL,
    pax INTEGER NOT NULL CHECK (pax BETWEEN 1 AND 10000),
    currency CHAR(3) NOT NULL DEFAULT 'INR',
    package_type TEXT NOT NULL DEFAULT 'FIT Package',
    details JSONB NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS sales_itineraries_org_recent
    ON sales_itineraries (organization_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS sales_pricing_presets (
    organization_id UUID NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pricing JSONB NOT NULL,
    PRIMARY KEY (organization_id, user_id)
);

ALTER TABLE booking_services ADD COLUMN IF NOT EXISTS photo_url TEXT;
ALTER TABLE booking_services ADD COLUMN IF NOT EXISTS is_catalog BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE booking_services ADD COLUMN IF NOT EXISTS catalog_city VARCHAR(150);
ALTER TABLE package_itinerary_days ADD COLUMN IF NOT EXISTS sales_services JSONB NOT NULL DEFAULT '[]';
