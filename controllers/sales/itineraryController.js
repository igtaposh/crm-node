import { randomUUID } from "node:crypto";
import { pool, send_database_error } from "../../config/db.js";
import { calculatePricing, decimal } from "../../utils/salesPricing.js";

const defaults = {
  packageCost: "0",
  flatMarkup: "0",
  markupPercent: "0",
  gst: "0",
  tcs: "0",
  tcsOnGst: false,
};
function bad(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}
const clean = (value, max = 200) =>
  typeof value === "string" ? value.trim().slice(0, max) : "";
const blankDay = (destination = "") => ({
  id: randomUUID(),
  destination,
  title: "",
  notes: "",
  services: [],
});

function reply(res, error) {
  if (error.status) {
    return res
      .status(error.status)
      .json({ success: false, message: error.message });
  }
  return send_database_error(res, error);
}

function pricingValues(input) {
  const pricing = { ...defaults };
  for (const key of [
    "packageCost",
    "flatMarkup",
    "markupPercent",
    "gst",
    "tcs",
  ]) {
    const value = input?.[key] ?? defaults[key];
    if (key === "packageCost" || key === "flatMarkup") decimal(value);
    else decimal(value, 100);
    pricing[key] = String(value);
  }
  pricing.tcsOnGst = input?.tcsOnGst === true;
  return pricing;
}

function basics(input) {
  const title = clean(input.title);
  const destinations = Array.isArray(input.destinations)
    ? input.destinations.map((value) => clean(value, 150)).filter(Boolean)
    : [];
  const pax = Number(input.pax);
  if (
    !title ||
    !destinations.length ||
    destinations.length > 60 ||
    !Number.isInteger(pax) ||
    pax < 1 ||
    pax > 10000
  ) {
    bad(
      "Enter a title, at least one destination, and a valid number of travellers.",
    );
  }
  return { title, destinations, pax };
}

function view(row) {
  return {
    ...row,
    totals: calculatePricing(row.details.days, row.details.pricing, row.pax),
  };
}

export async function listItineraries(req, res) {
  try {
    const { rows } = await pool.query(
      "SELECT id, title, destinations, pax, currency, updated_at FROM sales_itineraries WHERE organization_id = $1 AND title ILIKE $2 ORDER BY updated_at DESC LIMIT 100",
      [req.user.organization_id, `%${clean(req.query.search)}%`],
    );
    res.json({ success: true, data: rows });
  } catch (error) {
    return reply(res, error);
  }
}

export async function getItinerary(req, res) {
  try {
    const { rows } = await pool.query(
      "SELECT * FROM sales_itineraries WHERE id = $1 AND organization_id = $2",
      [req.params.id, req.user.organization_id],
    );
    if (!rows.length) bad("Itinerary not found.", 404);
    res.json({ success: true, data: view(rows[0]) });
  } catch (error) {
    return reply(res, error);
  }
}

export async function createItinerary(req, res) {
  const { organization_id, id } = req.user;
  const input = req.body || {};
  try {
    const preset = await pool.query(
      "SELECT pricing FROM sales_pricing_presets WHERE organization_id = $1 AND user_id = $2",
      [organization_id, id],
    );
    let pricing = pricingValues(preset.rows[0]?.pricing);
    let fields;
    let days;
    let currency = "INR";
    let inclusions = "";
    let exclusions = "";
    let terms = "";
    if (input.templateId) {
      const { rows } = await pool.query(
        `SELECT p.*, c.description AS policy,
          ARRAY(SELECT d.name FROM package_destinatons pd JOIN destinations d ON d.id = pd.destination_id
            WHERE pd.package_id = p.id AND d.organization_id = p.organization_id ORDER BY pd.sequence) AS places,
          (SELECT jsonb_agg(day ORDER BY day.day_number) FROM package_itinerary_days day WHERE day.package_id = p.id) AS days
         FROM tour_packages p LEFT JOIN cancellation_policies c ON c.id = p.cancellation_policy_id AND c.organization_id = p.organization_id
         WHERE p.id = $1 AND p.organization_id = $2 AND p.status = 'active'`,
        [input.templateId, organization_id],
      );
      const template = rows[0];
      if (!template) bad("Template not found.", 404);
      const places = template.places.length
        ? template.places
        : [
            ...new Set(
              (template.days || [])
                .map((day) => day.ending_point || day.starting_point)
                .filter(Boolean),
            ),
          ];
      fields = { title: template.name, destinations: places, pax: 1 };
      if (template.duration_days > 60 || template.days?.length > 60)
        bad("This template exceeds the 60-day limit.");
      days = (template.days || []).map((day) => ({
        ...blankDay(day.ending_point || day.starting_point || places[0]),
        title: day.title || "",
        services: day.sales_services || [],
        notes: [
          day.description,
          day.starting_point,
          day.ending_point,
          day.travel_duration,
          day.accommodation_notes,
          day.distance_km && `${day.distance_km} km`,
        ]
          .filter(Boolean)
          .join("\n"),
      }));
      while (days.length < Math.max(1, template.duration_days))
        days.push(blankDay(places[days.length] || places[0]));
      pricing = { ...defaults, packageCost: template.base_price || "0" };
      currency = template.currency.trim().toUpperCase();
      inclusions = Array.isArray(template.inclusions)
        ? template.inclusions.join("\n")
        : String(template.inclusions || "");
      exclusions = Array.isArray(template.exclusions)
        ? template.exclusions.join("\n")
        : String(template.exclusions || "");
      terms = template.policy || "";
    } else {
      fields = basics(input);
      const nights =
        input.nights === null || input.nights === ""
          ? NaN
          : Number(input.nights);
      if (!Number.isInteger(nights) || nights < 0 || nights > 59)
        bad("Enter a number of nights between 0 and 59.");
      days = Array.from({ length: nights + 1 }, (_, index) =>
        blankDay(
          fields.destinations[Math.min(index, fields.destinations.length - 1)],
        ),
      );
    }
    const totals = calculatePricing(days, pricing, fields.pax);
    const { rows } = await pool.query(
      "INSERT INTO sales_itineraries (organization_id, created_by, title, destinations, pax, currency, details) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *",
      [
        organization_id,
        id,
        fields.title,
        fields.destinations,
        fields.pax,
        currency,
        { days, pricing, inclusions, exclusions, terms },
      ],
    );
    res.status(201).json({ success: true, data: { ...rows[0], totals } });
  } catch (error) {
    return reply(res, error);
  }
}

export async function saveItinerary(req, res) {
  try {
    const input = req.body || {};
    const fields = basics(input);
    const details = input.details;
    if (
      !Number.isInteger(input.revision) ||
      !Array.isArray(details?.days) ||
      !details.days.length ||
      details.days.length > 60
    )
      bad("Provide a valid itinerary with 1 to 60 days.");
    const days = [];
    for (const day of details.days) {
      if (!Array.isArray(day?.services) || day.services.length > 50) {
        bad("A day can contain up to 50 services.");
      }
      const services = [];
      for (const service of day.services) {
        const title = clean(service?.title);
        if (
          !title ||
          !["hotel", "cab", "transfer", "activity"].includes(service.type) ||
          decimal(service.quantity, 10000) === 0n
        ) {
          bad("Provide a valid service title, type and quantity.");
        }
        decimal(service.rate);
        services.push({
          id: clean(service.id, 36) || randomUUID(),
          sourceId: clean(service.sourceId, 36),
          title,
          type: service.type,
          location: clean(service.location),
          photo: /^https?:\/\//i.test(service.photo || "")
            ? clean(service.photo, 2000)
            : "",
          rate: String(service.rate),
          quantity: String(service.quantity),
          notes: clean(service.notes, 1000),
        });
      }
      days.push({
        id: clean(day.id, 36) || randomUUID(),
        destination: clean(day.destination, 150),
        title: clean(day.title),
        notes: clean(day.notes, 10000),
        services,
      });
    }
    const pricing = pricingValues(details.pricing);
    const totals = calculatePricing(days, pricing, fields.pax);
    const { rows } = await pool.query(
      `UPDATE sales_itineraries SET title = $3, destinations = $4, pax = $5, details = $6, revision = revision + 1, updated_at = NOW()
       WHERE id = $1 AND organization_id = $2 AND revision = $7 RETURNING *`,
      [
        req.params.id,
        req.user.organization_id,
        fields.title,
        fields.destinations,
        fields.pax,
        {
          days,
          pricing,
          inclusions: clean(details.inclusions, 10000),
          exclusions: clean(details.exclusions, 10000),
          terms: clean(details.terms, 10000),
        },
        input.revision,
      ],
    );
    if (!rows.length) {
      const existing = await pool.query(
        "SELECT 1 FROM sales_itineraries WHERE id = $1 AND organization_id = $2",
        [req.params.id, req.user.organization_id],
      );
      if (!existing.rowCount) bad("Itinerary not found.", 404);
      bad(
        "This itinerary changed in another session. Reopen it before editing again.",
        409,
      );
    }
    res.json({ success: true, data: { ...rows[0], totals } });
  } catch (error) {
    return reply(res, error);
  }
}

export async function getPricingPreset(req, res) {
  try {
    const { rows } = await pool.query(
      "SELECT pricing FROM sales_pricing_presets WHERE organization_id = $1 AND user_id = $2",
      [req.user.organization_id, req.user.id],
    );
    return res.json({ success: true, data: rows[0]?.pricing || null });
  } catch (error) {
    return reply(res, error);
  }
}

export async function savePricingPreset(req, res) {
  try {
    const pricing = pricingValues(req.body);
    pricing.packageCost = "0";
    await pool.query(
      `INSERT INTO sales_pricing_presets (organization_id, user_id, pricing) VALUES ($1,$2,$3)
       ON CONFLICT (organization_id, user_id) DO UPDATE SET pricing = EXCLUDED.pricing`,
      [req.user.organization_id, req.user.id, pricing],
    );
    res.json({ success: true, data: pricing });
  } catch (error) {
    return reply(res, error);
  }
}

export async function listCatalog(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT s.id, s.service_name AS title, s.service_type AS type, COALESCE(s.photo_url, '') AS photo,
              COALESCE(s.catalog_city, supplier.city) AS location, s.supplier_cost AS rate, COALESCE(s.notes, '') AS notes
       FROM booking_services s LEFT JOIN suppliers supplier ON supplier.id = s.supplier_id AND supplier.organization_id = s.organization_id
       WHERE s.organization_id = $1 AND s.is_catalog AND s.service_type::text = ANY($2)
         AND ($3 = '' OR COALESCE(s.catalog_city, supplier.city) ILIKE $3) AND s.service_name ILIKE $4
       ORDER BY s.service_name LIMIT 100`,
      [
        req.user.organization_id,
        req.query.type === "transfer"
          ? ["transfer", "cab"]
          : [clean(req.query.type)],
        clean(req.query.city),
        `%${clean(req.query.search)}%`,
      ],
    );
    res.json({ success: true, data: rows });
  } catch (error) {
    return reply(res, error);
  }
}

export async function createCatalogItem(req, res) {
  try {
    const { title, type, location, rate, photo, notes } = req.body || {};
    if (
      !clean(title) ||
      !clean(location) ||
      !["hotel", "cab", "transfer", "activity"].includes(type)
    )
      bad("Provide a title, city and valid service type.");
    decimal(rate);
    if (photo && (typeof photo !== "string" || !/^https?:\/\//i.test(photo)))
      bad("Provide an HTTP or HTTPS photo URL.");
    const { rows } = await pool.query(
      `INSERT INTO booking_services (organization_id, service_name, service_type, catalog_city, supplier_cost, selling_price, photo_url, notes, is_catalog)
       VALUES ($1,$2,$3,$4,$5,$5,$6,$7,true) RETURNING id`,
      [
        req.user.organization_id,
        clean(title),
        type,
        clean(location, 150),
        rate,
        clean(photo, 2000) || null,
        clean(notes, 1000),
      ],
    );
    return res.status(201).json({ success: true, data: rows[0] });
  } catch (error) {
    return reply(res, error);
  }
}

export async function addTemplateService(req, res) {
  try {
    const { serviceId, quantity = "1", rate } = req.body || {};
    if (decimal(quantity, 10000) === 0n)
      bad("Quantity must be greater than zero.");
    if (rate !== undefined) decimal(rate);
    const { rows } = await pool.query(
      `UPDATE package_itinerary_days day SET sales_services = day.sales_services ||
          jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'sourceId', s.id, 'title', s.service_name,
            'type', s.service_type, 'photo', COALESCE(s.photo_url, ''), 'location', COALESCE(s.catalog_city, ''),
            'rate', COALESCE($6::numeric, s.supplier_cost)::text, 'quantity', $5::text, 'notes', COALESCE(s.notes, '')))
       FROM tour_packages p, booking_services s
       WHERE day.id = $1 AND p.id = $2 AND day.package_id = p.id AND p.organization_id = $3
         AND s.id = $4 AND s.organization_id = p.organization_id AND s.is_catalog AND jsonb_array_length(day.sales_services) < 50
       RETURNING day.id`,
      [
        req.params.dayId,
        req.params.id,
        req.user.organization_id,
        serviceId,
        quantity,
        rate ?? null,
      ],
    );
    if (!rows.length)
      bad(
        "Template day or service unavailable, or the day already has 50 services.",
        404,
      );
    return res.json({ success: true, data: rows[0] });
  } catch (error) {
    return reply(res, error);
  }
}
