import { randomUUID } from "node:crypto";
import { pool, send_database_error } from "../../config/db.js";
import { calculatePricing } from "../../utils/salesPricing.js";

const stages = ["new", "qualified", "planning", "quoted", "follow_up", "negotiation", "payment_pending", "confirmed", "lost"];
function fail(status, message) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function sendError(res, error) {
  if (error.status) {
    return res.status(error.status).json({ success: false, message: error.message });
  }
  return send_database_error(res, error);
}

const peopleSql = `SELECT DISTINCT u.id, u.name FROM users u JOIN user_roles ur ON ur.user_id = u.id
  JOIN roles r ON r.id = ur.role_id AND r.organization_id = u.organization_id
  LEFT JOIN role_permissions rp ON rp.role_id = r.id
  LEFT JOIN permissions p ON p.id = rp.permission_id
    AND (p.organization_id IS NULL OR p.organization_id = u.organization_id)
  WHERE u.organization_id = $1 AND u.status = 'active'
    AND (r.name = 'admin' OR (p.module = 'crm' AND p.action IN ('read', 'create')))`;

export async function salesUsers(req, res) {
  try {
    const result = await pool.query(peopleSql + " ORDER BY u.name", [req.user.organization_id]);
    return res.json({ success: true, data: result.rows });
  } catch (error) {
    return sendError(res, error);
  }
}

function listFilters(req) {
  const page = Math.max(1, Math.min(100000, parseInt(req.query.page, 10) || 1));
  const search = `%${String(req.query.search || "").slice(0, 200)}%`;
  const filter = String(req.query.filter || "").slice(0, 100);
  return { values: [req.user.organization_id, search, filter], offset: (page - 1) * 20 };
}

export async function listClients(req, res) {
  try {
    const { values, offset } = listFilters(req);
    const sort = req.query.sort === "name" ? "name" : "created_at";
    const direction = req.query.direction === "asc" ? "ASC" : "DESC";
    const matchingClients = `FROM customers
      WHERE organization_id = $1 AND deleted_at IS NULL
        AND concat_ws(' ', name, email, phone) ILIKE $2
        AND ($3 = '' OR customer_type::text = $3)`;
    const [records, count] = await Promise.all([
      pool.query(`SELECT * ${matchingClients} ORDER BY ${sort} ${direction}, id LIMIT 20 OFFSET $4`, [...values, offset]),
      pool.query(`SELECT count(*)::int AS total ${matchingClients}`, values),
    ]);
    return res.json({ success: true, data: { rows: records.rows, total: count.rows[0].total } });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function listQueries(req, res) {
  try {
    const { values, offset } = listFilters(req);
    const sort = req.query.sort === "name" ? "c.name" : "e.created_at";
    const direction = req.query.direction === "asc" ? "ASC" : "DESC";
    const matchingQueries = `FROM enquiries e
      LEFT JOIN customers c ON c.id = e.customer_id AND c.organization_id = e.organization_id
      WHERE e.organization_id = $1 AND concat_ws(' ', e.enquiry_number, e.destination, c.name) ILIKE $2
        AND ($3 = '' OR e.sales_stage = $3)`;
    const [records, count] = await Promise.all([
      pool.query(`SELECT e.*, c.name AS client_name ${matchingQueries} ORDER BY ${sort} ${direction}, e.id LIMIT 20 OFFSET $4`, [...values, offset]),
      pool.query(`SELECT count(*)::int AS total ${matchingQueries}`, values),
    ]);
    return res.json({ success: true, data: { rows: records.rows, total: count.rows[0].total } });
  } catch (error) {
    return sendError(res, error);
  }
}

async function activity(db, queryId, userId, message) {
  await db.query("INSERT INTO sales_query_activity (enquiry_id, user_id, message) VALUES ($1,$2,$3)", [queryId, userId, message]);
}

export async function createQuery(req, res) {
  let db;
  try {
    db = await pool.connect();
    await db.query("BEGIN");
    const { organization_id, id } = req.user;
    const { customerId, destination, start, end, pax, budget, source, assignedTo, notes } = req.body || {};
    if (typeof destination !== "string" || !destination.trim() || !Number.isInteger(pax) || pax < 1 || pax > 10000) fail(400, "Destination and a valid passenger count are required.");
    if (budget != null && !/^\d{1,12}(\.\d{1,2})?$/.test(String(budget))) fail(400, "Enter a valid budget.");
    if ([start, end].some((date) => date && (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)))) fail(400, "Provide valid travel dates.");
    if (start && end && end < start) fail(400, "The travel end date must be on or after the start date.");
    const customer = await db.query("SELECT id FROM customers WHERE organization_id = $1 AND id = $2 AND deleted_at IS NULL", [organization_id, customerId]);
    if (!customer.rowCount) fail(400, "Choose a client from your organization.");
    const assignee = assignedTo || id;
    const people = await db.query(peopleSql + " AND u.id = $2", [organization_id, assignee]);
    if (!people.rowCount) fail(400, "Choose an active Sales representative.");
    const { rows } = await db.query(
      `INSERT INTO enquiries (organization_id, customer_id, assigned_to, enquiry_number, destination, travel_start_date,
         travel_end_date, adults, children, infants, budget, transport_required, hotel_required, special_requirements, sales_source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,0,0,$9,false,false,$10,$11) RETURNING *`,
      [organization_id, customerId, assignee, `Q-${randomUUID()}`, destination.trim().slice(0, 200), start || null, end || null, pax,
        budget ?? null, String(notes || "").slice(0, 10000), String(source || "").slice(0, 100)],
    );
    await activity(db, rows[0].id, id, "Query created");
    await db.query("COMMIT");
    return res.json({ success: true, data: rows[0] });
  } catch (error) {
    if (db) await db.query("ROLLBACK");
    return sendError(res, error);
  } finally {
    if (db) db.release();
  }
}

export async function queryDetail(req, res) {
  try {
    const args = [req.params.id, req.user.organization_id];
    const { rows } = await pool.query(
      `SELECT e.*, c.name AS client_name, c.email AS client_email, c.phone AS client_phone, u.name AS rep
       FROM enquiries e LEFT JOIN customers c ON c.id = e.customer_id AND c.organization_id = e.organization_id
       LEFT JOIN users u ON u.id = e.assigned_to AND u.organization_id = e.organization_id
       WHERE e.id = $1 AND e.organization_id = $2`, args,
    );
    if (!rows.length) fail(404, "Query not found.");
    const [history, quotations] = await Promise.all([
      pool.query(`SELECT a.id, a.message, a.created_at, u.name FROM sales_query_activity a
        JOIN enquiries e ON e.id = a.enquiry_id LEFT JOIN users u ON u.id = a.user_id AND u.organization_id = e.organization_id
        WHERE e.id = $1 AND e.organization_id = $2 ORDER BY a.created_at DESC, a.id DESC`, args),
      pool.query(`SELECT id, qoutaion_number, status, total_amount, currency, sales_booking_id, sales_snapshot->>'title' AS title
        FROM qoutations WHERE enquiry_id = $1 AND organization_id = $2 AND sales_snapshot IS NOT NULL ORDER BY created_at DESC`, args),
    ]);
    return res.json({ success: true, data: { query: rows[0], history: history.rows, quotations: quotations.rows, stages } });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function updateQuery(req, res) {
  let db;
  try {
    db = await pool.connect();
    await db.query("BEGIN");
    const { stage, note, followup } = req.body || {};
    if (stage && (!stages.includes(stage) || stage === "confirmed")) fail(400, "Confirm a quotation to move the query to Confirmed.");
    const { rows } = await db.query(
      `UPDATE enquiries SET sales_stage = COALESCE($3::text, sales_stage),
         sales_followup = CASE WHEN $4::boolean THEN $5::timestamptz ELSE sales_followup END,
         status = CASE WHEN $3::text = 'lost' THEN 'closed'::enquiry_status_type WHEN $3::text = 'quoted' THEN 'qouted'::enquiry_status_type
                       WHEN $3::text IS NOT NULL THEN 'open'::enquiry_status_type ELSE status END
       WHERE id = $1 AND organization_id = $2 AND (sales_stage <> 'confirmed' OR $3::text IS NULL) RETURNING *`,
      [req.params.id, req.user.organization_id, stage || null, followup !== undefined, followup || null],
    );
    if (!rows.length) fail(404, "Query is unavailable for this change.");
    if (stage) await activity(db, req.params.id, req.user.id, `Stage changed to ${stage.replaceAll("_", " ")}`);
    if (followup !== undefined) await activity(db, req.params.id, req.user.id, followup ? `Follow-up scheduled for ${followup}` : "Follow-up cleared");
    if (typeof note === "string" && note.trim()) await activity(db, req.params.id, req.user.id, note.trim().slice(0, 10000));
    await db.query("COMMIT");
    return res.json({ success: true, data: rows[0] });
  } catch (error) {
    if (db) await db.query("ROLLBACK");
    return sendError(res, error);
  } finally {
    if (db) db.release();
  }
}

export async function attachQuote(req, res) {
  let db;
  try {
    db = await pool.connect();
    await db.query("BEGIN");
    const { organization_id, id } = req.user;
    const { rows } = await db.query(
      `SELECT e.customer_id, i.id, i.title, i.destinations, i.currency, i.pax, i.details, i.revision
       FROM enquiries e JOIN sales_itineraries i ON i.organization_id = e.organization_id
       JOIN customers c ON c.id = e.customer_id AND c.organization_id = e.organization_id AND c.deleted_at IS NULL
       WHERE e.id = $1 AND e.organization_id = $2 AND i.id = $3 FOR UPDATE OF e`,
      [req.params.id, organization_id, req.body?.itineraryId],
    );
    const itinerary = rows[0];
    if (!itinerary) fail(404, "Query or itinerary not found.");
    const prior = await db.query(
      "SELECT id FROM qoutations WHERE organization_id = $1 AND enquiry_id = $2 AND sales_itinerary_id = $3 AND sales_itinerary_revision = $4",
      [organization_id, req.params.id, itinerary.id, itinerary.revision],
    );
    if (prior.rowCount) {
      await db.query("COMMIT");
      return res.json({ success: true, data: prior.rows[0] });
    }
    const totals = calculatePricing(itinerary.details.days, itinerary.details.pricing, itinerary.pax);
    const snapshot = {
      title: itinerary.title, destinations: itinerary.destinations, pax: itinerary.pax,
      days: itinerary.details.days, inclusions: itinerary.details.inclusions, exclusions: itinerary.details.exclusions,
      terms: itinerary.details.terms, gst: totals.gst, tcs: totals.tcs, perPerson: totals.perPerson,
    };
    const result = await db.query(
      `INSERT INTO qoutations (organization_id, enquiry_id, customer_id, prepared_by, qoutaion_number, subtotal, discount,
         taxable_amount, tax_amount, total_amount, currency, status, terms, sales_itinerary_id, sales_snapshot, sales_itinerary_revision)
       VALUES ($1,$2,$3,$4,$5,$6,0,$6,$7::numeric + $8::numeric,$9,$10,'draft',$11,$12,$13,$14) RETURNING id`,
      [organization_id, req.params.id, itinerary.customer_id, id, `QT-${randomUUID()}`, totals.subtotal, totals.gst, totals.tcs,
        totals.total, itinerary.currency, snapshot.terms, itinerary.id, snapshot, itinerary.revision],
    );
    await activity(db, req.params.id, id, `Quotation attached: ${itinerary.title}`);
    await db.query("COMMIT");
    return res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    if (db) await db.query("ROLLBACK");
    return sendError(res, error);
  } finally {
    if (db) db.release();
  }
}

export async function quotePreview(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT q.id, q.qoutaion_number, q.currency, q.total_amount, q.sales_snapshot,
         o.name AS organization, o.email AS organization_email, o.phone AS organization_phone, o.website,
         c.name AS client, c.email AS client_email, c.phone AS client_phone, e.travel_start_date, e.travel_end_date
       FROM qoutations q JOIN organizations o ON o.id = q.organization_id
       JOIN customers c ON c.id = q.customer_id AND c.organization_id = q.organization_id
       LEFT JOIN enquiries e ON e.id = q.enquiry_id AND e.organization_id = q.organization_id
       WHERE q.id = $1 AND q.organization_id = $2 AND q.sales_snapshot IS NOT NULL`,
      [req.params.id, req.user.organization_id],
    );
    if (!rows.length) fail(404, "Quotation not found.");
    const quote = rows[0];
    const snapshot = quote.sales_snapshot;
    const preview = {
      ...quote,
      sales_snapshot: { ...snapshot, days: snapshot.days.map((day) => ({
        ...day, services: day.services.map(({ id, title, type, photo, location, quantity }) => ({ id, title, type, photo, location, quantity })),
      })) },
    };
    return res.json({ success: true, data: preview });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function updateQuote(req, res) {
  let db;
  try {
    db = await pool.connect();
    await db.query("BEGIN");
    const { organization_id, id } = req.user;
    const status = req.body?.status;
    if (!["draft", "sent", "rejected", "expired", "confirmed"].includes(status)) fail(400, "Choose a valid quotation status.");
    const { rows } = await db.query(
      `SELECT q.*, e.travel_start_date, e.travel_end_date, e.assigned_to
       FROM qoutations q JOIN enquiries e ON e.id = q.enquiry_id AND e.organization_id = q.organization_id
       WHERE q.id = $1 AND q.organization_id = $2 AND q.sales_snapshot IS NOT NULL FOR UPDATE OF q, e`,
      [req.params.id, organization_id],
    );
    const quote = rows[0];
    if (!quote) fail(404, "Quotation not found.");
    if (quote.sales_booking_id) {
      if (status === "confirmed") {
        await db.query("COMMIT");
        return res.json({ success: true, data: { bookingId: quote.sales_booking_id } });
      }
      fail(409, "A confirmed quotation cannot change status.");
    }
    if (status !== "confirmed") {
      if (status !== quote.status) {
        await db.query("UPDATE qoutations SET status = $2 WHERE id = $1", [quote.id, status]);
        await activity(db, quote.enquiry_id, id, `Quotation ${quote.qoutaion_number} marked ${status}`);
      }
      await db.query("COMMIT");
      return res.json({ success: true, data: { status } });
    }
    const prior = await db.query("SELECT id FROM qoutations WHERE enquiry_id = $1 AND organization_id = $2 AND sales_booking_id IS NOT NULL", [quote.enquiry_id, organization_id]);
    if (prior.rowCount) fail(409, "This query already has a confirmed quotation.");
    const booking = await db.query(
      `INSERT INTO bookings (organization_id, booking_number, customer_id, qoutation_id, assign_to, booking_date, check_in, check_out,
         adults, children, infants, subtotal, discount, tax_amount, final_amount, currency, booking_status)
       VALUES ($1,$2,$3,$4,$5,CURRENT_DATE,$6,$7,$8,0,0,$9,0,$10,$11,$12,'confirmed') RETURNING id`,
      [organization_id, `B-${randomUUID()}`, quote.customer_id, quote.id, quote.assigned_to, quote.travel_start_date, quote.travel_end_date,
        quote.sales_snapshot.pax, quote.subtotal, quote.tax_amount, quote.total_amount, quote.currency],
    );
    const bookingId = booking.rows[0].id;
    await db.query("UPDATE qoutations SET status = 'accepted', sales_booking_id = $2 WHERE id = $1", [quote.id, bookingId]);
    await db.query("UPDATE enquiries SET sales_stage = 'confirmed', status = 'converted' WHERE id = $1", [quote.enquiry_id]);
    await db.query(
      `INSERT INTO notifications (organization_id, user_id, title, message, type, is_read)
       SELECT DISTINCT $1::uuid, u.id, 'New confirmed Sales booking', $2::text, 'info'::notification_type, false
       FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id AND r.organization_id = u.organization_id
       WHERE u.organization_id = $1 AND u.status = 'active' AND lower(r.name) IN ('service','operations')`,
      [organization_id, `${quote.sales_snapshot.title} · Booking ${bookingId}`],
    );
    await activity(db, quote.enquiry_id, id, `Quotation confirmed and handed off to Service. Booking ${bookingId}`);
    await db.query("COMMIT");
    return res.json({ success: true, data: { bookingId } });
  } catch (error) {
    if (db) await db.query("ROLLBACK");
    return sendError(res, error);
  } finally {
    if (db) db.release();
  }
}

export async function handoffs(req, res) {
  try {
    const { rows } = await pool.query(
      `SELECT q.id, q.qoutaion_number, q.sales_snapshot, q.total_amount, q.currency, b.id AS booking_id, b.booking_number,
         b.check_in, b.check_out, c.name AS client, c.email, c.phone
       FROM qoutations q JOIN bookings b ON b.id = q.sales_booking_id AND b.organization_id = q.organization_id
       JOIN customers c ON c.id = q.customer_id AND c.organization_id = q.organization_id
       WHERE q.organization_id = $1 ORDER BY b.created_at DESC LIMIT 100`, [req.user.organization_id],
    );
    return res.json({ success: true, data: rows });
  } catch (error) {
    return sendError(res, error);
  }
}

export async function salesDashboard(req, res) {
  try {
    const { user, from, to } = req.query;
    if (from && to && from > to) fail(400, "Choose a valid date range.");

    const values = [req.user.organization_id, user || null, from || null, to || null];
    // All booking charts use the same organization, representative and date filters.
    const confirmedBookings = `FROM bookings b
      JOIN qoutations q ON q.id = b.qoutation_id AND q.organization_id = b.organization_id
      LEFT JOIN enquiries e ON e.id = q.enquiry_id AND e.organization_id = b.organization_id
      WHERE b.organization_id = $1 AND b.booking_status IN ('confirmed', 'ongoing', 'completed')
        AND ($2::uuid IS NULL OR e.assigned_to = $2)
        AND ($3::date IS NULL OR b.booking_date >= $3)
        AND ($4::date IS NULL OR b.booking_date <= $4)`;

    const [queries, quotes, sales, trend, mix, invoices] = await Promise.all([
      pool.query(
        `SELECT count(*)::int AS queries,
           count(*) FILTER (WHERE status NOT IN ('closed', 'converted') AND sales_stage NOT IN ('lost', 'confirmed'))::int AS active,
           count(*) FILTER (WHERE status = 'converted' OR sales_stage = 'confirmed')::int AS converted
         FROM enquiries
         WHERE organization_id = $1 AND ($2::uuid IS NULL OR assigned_to = $2)
           AND ($3::date IS NULL OR created_at >= $3) AND ($4::date IS NULL OR created_at < $4 + 1)`,
        values,
      ),
      pool.query(
        `SELECT count(*)::int AS quotes
         FROM qoutations q JOIN enquiries e ON e.id = q.enquiry_id AND e.organization_id = q.organization_id
         WHERE q.organization_id = $1 AND ($2::uuid IS NULL OR e.assigned_to = $2)
           AND ($3::date IS NULL OR q.created_at >= $3) AND ($4::date IS NULL OR q.created_at < $4 + 1)`,
        values,
      ),
      pool.query(`SELECT trim(b.currency) AS label, sum(b.final_amount) AS value
        ${confirmedBookings} GROUP BY b.currency ORDER BY b.currency`, values),
      pool.query(`SELECT to_char(b.booking_date, 'YYYY-MM') AS label, count(*)::int AS value
        ${confirmedBookings} GROUP BY 1 ORDER BY 1`, values),
      pool.query(`SELECT service->>'type' AS label, count(*)::int AS value
        FROM (SELECT q.sales_snapshot ${confirmedBookings}) confirmed,
          jsonb_array_elements(confirmed.sales_snapshot->'days') day,
          jsonb_array_elements(day->'services') service GROUP BY 1 ORDER BY 1`, values),
      pool.query(`SELECT status::text AS label, count(*)::int AS value FROM invoices
        WHERE organization_id = $1 AND booking_id IN (SELECT b.id ${confirmedBookings})
        GROUP BY 1 ORDER BY 1`, values),
    ]);

    let bookings = 0;
    for (const month of trend.rows) bookings += month.value;

    return res.json({
      success: true,
      data: {
        ...queries.rows[0],
        quotes: quotes.rows[0].quotes,
        bookings,
        sales: sales.rows.length ? sales.rows.map((sale) => ({ label: sale.label, value: Number(sale.value) })) : null,
        trend: trend.rows.length ? trend.rows : null,
        mix: mix.rows.length ? mix.rows : null,
        invoices: invoices.rows.length ? invoices.rows : null,
      },
    });
  } catch (error) {
    return sendError(res, error);
  }
}
