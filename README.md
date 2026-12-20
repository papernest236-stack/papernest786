# PaperNest — Hostinger-ready starter

This project includes a stationery storefront, cart, checkout, admin login, order review, UPI QR settings, and PostgreSQL storage.

## Important before launch

This is a starter project, not a fully audited production e-commerce platform. Test it thoroughly before accepting real orders. It intentionally does **not** automatically mark UPI payments as paid: the admin must check the actual bank/UPI account before marking an order verified.

### Requirements
- Node.js 20+
- PostgreSQL database
- Persistent storage for the `uploads/` directory, or change uploads to a durable object-storage service before launch.
- HTTPS hosting

### Environment variables
Copy `.env.example` values into your hosting provider's environment-variable panel:
- `DATABASE_URL`: PostgreSQL connection URL
- `SESSION_SECRET`: random secret of 32+ characters
- `ADMIN_USERNAME`: admin login username
- `ADMIN_PASSWORD`: strong unique admin password
- `PGSSL`: `true` only if your database provider requires SSL
- `NODE_ENV=production`

Never commit a real `.env` file, passwords, session secrets, or database credentials to GitHub.

### Run locally
1. Install Node.js 20 or newer and PostgreSQL.
2. Run `npm install`.
3. Set environment variables in your terminal or a local `.env` file.
4. Run `npm start`.
5. Open `http://localhost:3000`.

The database tables and sample stationery products are created automatically at first start.

### Hostinger deployment
Choose a Hostinger plan that explicitly supports Node.js applications and the required Node version. Configure the GitHub repository, build/install command `npm install`, and start command `npm start`. Add all environment variables in the hosting control panel.

Before purchasing, confirm with Hostinger that the exact plan supports:
1. Node.js 20+ / Express long-running app
2. PostgreSQL access (or use a separate managed PostgreSQL provider)
3. Persistent writable storage for `uploads/`, or use object storage for uploaded payment screenshots and QR images
4. HTTPS and backups

Do not assume that all shared hosting plans support Node.js or PostgreSQL. A VPS may offer more control but requires server administration.

### Store behavior
- Minimum order subtotal: ₹7,999
- Delivery charge: ₹0
- Payment: customer pays externally via UPI, enters UTR and uploads a screenshot
- Verification: manual by admin after checking the actual bank/UPI account
- Admin URL: `/admin.html`
- Admin can add products, change UPI ID / QR image, and review orders

### Known limitations / launch checklist
- Add rate limiting and stronger login protections before public launch.
- Add CSRF protection and a privacy policy / terms / refund policy.
- Validate uploaded image content beyond MIME metadata; consider malware scanning.
- Use durable object storage for screenshots and QR images if the host's filesystem is not persistent.
- Add product editing, stock tracking, order notifications, and backups as needed.
- Test checkout, failed uploads, database restarts, admin sessions, and mobile layouts.
- Do not treat a screenshot or UTR alone as proof of payment.
Paper Nest deployment update.
