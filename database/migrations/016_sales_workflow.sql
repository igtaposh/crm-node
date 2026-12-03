DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'enquiries' AND column_name = 'sales_stage'
    ) THEN
        ALTER TABLE enquiries ADD COLUMN sales_stage TEXT NOT NULL DEFAULT 'new'
            CHECK (sales_stage IN ('new', 'qualified', 'planning', 'quoted', 'follow_up', 'negotiation', 'payment_pending', 'confirmed', 'lost'));
        UPDATE enquiries SET sales_stage = CASE status
            WHEN 'qouted' THEN 'quoted'
            WHEN 'converted' THEN 'confirmed'
            WHEN 'closed' THEN 'lost'
            ELSE 'new'
        END WHERE status <> 'open';
    END IF;
END
$$;
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS sales_source VARCHAR(100);
ALTER TABLE enquiries ADD COLUMN IF NOT EXISTS sales_followup TIMESTAMPTZ;

ALTER TABLE qoutations ADD COLUMN IF NOT EXISTS sales_itinerary_id UUID REFERENCES sales_itineraries(id) ON DELETE SET NULL;
ALTER TABLE qoutations ADD COLUMN IF NOT EXISTS sales_snapshot JSONB;
ALTER TABLE qoutations ADD COLUMN IF NOT EXISTS sales_booking_id UUID REFERENCES bookings(id);

CREATE TABLE IF NOT EXISTS sales_query_activity (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    enquiry_id UUID NOT NULL REFERENCES enquiries(id) ON DELETE CASCADE,
    user_id UUID REFERENCES users(id) ON DELETE SET NULL,
    message TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS sales_query_activity_enquiry
    ON sales_query_activity (enquiry_id, created_at DESC);

ALTER TABLE qoutations ADD COLUMN IF NOT EXISTS sales_itinerary_revision INTEGER;
CREATE UNIQUE INDEX IF NOT EXISTS sales_quote_itinerary_revision
    ON qoutations (enquiry_id, sales_itinerary_id, sales_itinerary_revision)
    WHERE sales_itinerary_revision IS NOT NULL;
