const express = require('express');
const sqlite3 = require('sqlite3').verbose();
const bodyParser = require('body-parser');
const cors = require('cors');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const PDFDocument = require('pdfkit');
const fs = require('fs');

const app = express();
const PORT = 5000;

// Middleware
app.use(cors());
app.use(bodyParser.json());
app.use(express.static('public'));

// Database setup
const db = new sqlite3.Database('./quotes.db', (err) => {
  if (err) console.error(err);
  else console.log('Connected to SQLite database');
});

// Initialize database tables
const initDB = () => {
  db.serialize(() => {
    // Products table
    db.run(`
      CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        default_price REAL NOT NULL
      )
    `);

    // Quotes table
    db.run(`
      CREATE TABLE IF NOT EXISTS quotes (
        id TEXT PRIMARY KEY,
        customer_name TEXT NOT NULL,
        date TEXT NOT NULL,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP
      )
    `);

    // Quote items table
    db.run(`
      CREATE TABLE IF NOT EXISTS quote_items (
        id TEXT PRIMARY KEY,
        quote_id TEXT NOT NULL,
        product_id TEXT NOT NULL,
        quantity INTEGER NOT NULL,
        default_price REAL NOT NULL,
        custom_price REAL,
        FOREIGN KEY (quote_id) REFERENCES quotes(id),
        FOREIGN KEY (product_id) REFERENCES products(id)
      )
    `);

    // Seed sample products
    const products = [
      { name: 'Web Development', price: 5000 },
      { name: 'UI/UX Design', price: 3000 },
      { name: 'Mobile App Development', price: 7500 },
      { name: 'Consulting', price: 1500 },
      { name: 'Maintenance & Support', price: 2000 }
    ];

    products.forEach(product => {
      db.run(
        'INSERT OR IGNORE INTO products (id, name, default_price) VALUES (?, ?, ?)',
        [uuidv4(), product.name, product.price]
      );
    });
  });
};

initDB();

// Routes

// Get all products
app.get('/api/products', (req, res) => {
  db.all('SELECT * FROM products', (err, rows) => {
    if (err) res.status(500).json({ error: err.message });
    else res.json(rows);
  });
});

// Create a new quote
app.post('/api/quotes', (req, res) => {
  const { customer_name, date } = req.body;
  const id = uuidv4();

  db.run(
    'INSERT INTO quotes (id, customer_name, date) VALUES (?, ?, ?)',
    [id, customer_name, date],
    function(err) {
      if (err) res.status(500).json({ error: err.message });
      else res.json({ id, customer_name, date, items: [] });
    }
  );
});

// Get all quotes
app.get('/api/quotes', (req, res) => {
  db.all('SELECT * FROM quotes ORDER BY created_at DESC', (err, quotes) => {
    if (err) return res.status(500).json({ error: err.message });

    let completed = 0;
    quotes.forEach((quote, index) => {
      db.all(
        `SELECT qi.*, p.name FROM quote_items qi 
         JOIN products p ON qi.product_id = p.id 
         WHERE qi.quote_id = ?`,
        [quote.id],
        (err, items) => {
          quotes[index].items = items || [];
          completed++;
          if (completed === quotes.length) res.json(quotes);
        }
      );
    });

    if (quotes.length === 0) res.json([]);
  });
});

// Get single quote
app.get('/api/quotes/:id', (req, res) => {
  const { id } = req.params;

  db.get('SELECT * FROM quotes WHERE id = ?', [id], (err, quote) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!quote) return res.status(404).json({ error: 'Quote not found' });

    db.all(
      `SELECT qi.*, p.name FROM quote_items qi 
       JOIN products p ON qi.product_id = p.id 
       WHERE qi.quote_id = ?`,
      [id],
      (err, items) => {
        quote.items = items || [];
        res.json(quote);
      }
    );
  });
});

// Add item to quote
app.post('/api/quotes/:id/items', (req, res) => {
  const { id } = req.params;
  const { product_id, quantity, custom_price } = req.body;
  const itemId = uuidv4();

  // Get product default price
  db.get('SELECT default_price FROM products WHERE id = ?', [product_id], (err, product) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!product) return res.status(404).json({ error: 'Product not found' });

    db.run(
      `INSERT INTO quote_items (id, quote_id, product_id, quantity, default_price, custom_price)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [itemId, id, product_id, quantity, product.default_price, custom_price || null],
      function(err) {
        if (err) res.status(500).json({ error: err.message });
        else res.json({ id: itemId, product_id, quantity, default_price: product.default_price, custom_price });
      }
    );
  });
});

// Update quote item
app.put('/api/quotes/:quoteId/items/:itemId', (req, res) => {
  const { quoteId, itemId } = req.params;
  const { quantity, custom_price } = req.body;

  db.run(
    'UPDATE quote_items SET quantity = ?, custom_price = ? WHERE id = ? AND quote_id = ?',
    [quantity, custom_price || null, itemId, quoteId],
    function(err) {
      if (err) res.status(500).json({ error: err.message });
      else res.json({ success: true });
    }
  );
});

// Delete quote item
app.delete('/api/quotes/:quoteId/items/:itemId', (req, res) => {
  const { quoteId, itemId } = req.params;

  db.run(
    'DELETE FROM quote_items WHERE id = ? AND quote_id = ?',
    [itemId, quoteId],
    function(err) {
      if (err) res.status(500).json({ error: err.message });
      else res.json({ success: true });
    }
  );
});

// Delete quote
app.delete('/api/quotes/:id', (req, res) => {
  const { id } = req.params;

  db.run('BEGIN TRANSACTION');
  
  db.run('DELETE FROM quote_items WHERE quote_id = ?', [id], (err) => {
    if (err) {
      db.run('ROLLBACK');
      return res.status(500).json({ error: err.message });
    }

    db.run('DELETE FROM quotes WHERE id = ?', [id], (err) => {
      if (err) {
        db.run('ROLLBACK');
        return res.status(500).json({ error: err.message });
      }

      db.run('COMMIT');
      res.json({ success: true });
    });
  });
});

// Export quote to PDF
app.get('/api/quotes/:id/export-pdf', (req, res) => {
  const { id } = req.params;

  db.get('SELECT * FROM quotes WHERE id = ?', [id], (err, quote) => {
    if (err || !quote) return res.status(404).json({ error: 'Quote not found' });

    db.all(
      `SELECT qi.*, p.name FROM quote_items qi 
       JOIN products p ON qi.product_id = p.id 
       WHERE qi.quote_id = ?`,
      [id],
      (err, items) => {
        if (err) return res.status(500).json({ error: err.message });

        // Create PDF
        const doc = new PDFDocument();
        res.setHeader('Content-Type', 'application/pdf');
        res.setHeader('Content-Disposition', `attachment; filename="quote-${id}.pdf"`);

        doc.pipe(res);

        // Header
        doc.fontSize(24).font('Helvetica-Bold').text('QUOTE', { align: 'center' });
        doc.moveDown(0.5);

        // Quote details
        doc.fontSize(12).font('Helvetica').text(`Quote ID: ${id}`, { align: 'right' });
        doc.text(`Date: ${quote.date}`, { align: 'right' });
        doc.moveDown(1);

        // Customer info
        doc.font('Helvetica-Bold').text('Customer:');
        doc.font('Helvetica').text(quote.customer_name);
        doc.moveDown(1);

        // Table header
        const startX = 50;
        const startY = doc.y;
        doc.font('Helvetica-Bold').fontSize(11);
        doc.text('Product', startX, startY);
        doc.text('Qty', startX + 280, startY);
        doc.text('Price', startX + 330, startY);
        doc.text('Total', startX + 430, startY);

        doc.moveTo(startX, startY + 18).lineTo(startX + 500, startY + 18).stroke();
        doc.moveDown(1);

        // Table rows
        let subtotal = 0;
        doc.font('Helvetica').fontSize(10);

        items.forEach(item => {
          const price = item.custom_price || item.default_price;
          const total = quantity * price;
          subtotal += total;

          doc.text(item.name, startX);
          doc.text(item.quantity.toString(), startX + 280);
          doc.text(`€${price.toFixed(2)}`, startX + 330);
          doc.text(`€${total.toFixed(2)}`, startX + 430);
          doc.moveDown(0.8);
        });

        doc.moveTo(startX, doc.y).lineTo(startX + 500, doc.y).stroke();
        doc.moveDown(0.5);

        // Totals
        doc.font('Helvetica-Bold').fontSize(12);
        doc.text(`Subtotal: €${subtotal.toFixed(2)}`, startX + 330, { align: 'right' });
        doc.moveDown(0.5);
        doc.text(`Total: €${subtotal.toFixed(2)}`, startX + 330, { align: 'right' });

        doc.end();
      }
    );
  });
});

app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});
