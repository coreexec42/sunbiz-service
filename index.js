const express    = require('express');
const puppeteer  = require('puppeteer');

const app  = express();
const PORT = process.env.PORT || 3579;
const API_KEY = process.env.API_KEY || 'sunbiz-cepmp-key';

app.use(express.json());

// Auth middleware
app.use((req, res, next) => {
    const key = req.headers['x-api-key'];
    if(key !== API_KEY) {
        return res.status(401).json({ success: false, error: 'Unauthorized' });
    }
    next();
});

// Health check
app.get('/health', (req, res) => {
    res.json({ status: 'ok' });
});

// Verify endpoint
app.get('/verify/:docNumber', async (req, res) => {
    const doc = req.params.docNumber.toUpperCase().replace(/[^A-Z0-9]/g, '');

    if(!/^[A-Z][A-Z0-9]{4,14}$/.test(doc)) {
        return res.json({ success: false, error: 'Invalid document number format.' });
    }

    let browser;
    try {
        browser = await puppeteer.launch({
            headless: 'new',
            args: [
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-gpu',
                '--no-first-run',
                '--no-zygote',
                '--single-process'
            ]
        });

        const page = await browser.newPage();
        await page.setUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36');

        // Navigate to Sunbiz search by document number
        await page.goto('https://search.sunbiz.org/Inquiry/CorporationSearch/ByDocumentNumber', {
            waitUntil: 'networkidle2',
            timeout: 30000
        });

        // Fill in document number and search
        await page.type('input[name="SearchTerm"]', doc);
        await Promise.all([
            page.waitForNavigation({ waitUntil: 'networkidle2', timeout: 30000 }),
            page.click('input[type="submit"]')
        ]);

        const url = page.url();
        const html = await page.content();

        // Check if redirected to detail page
        const isDetail = html.includes('corporationName') || html.includes('detailSection') || html.includes('Detail by Document Number');

        let companyName = '';
        let status      = '';
        let address     = '';

        if(isDetail) {
            // Extract from detail page
            companyName = await page.evaluate(() => {
                const el = document.querySelector('.corporationName') ||
                           document.querySelector('[class*="corporationName"]');
                return el ? el.textContent.trim() : '';
            }).catch(() => '');

            status = await page.evaluate(() => {
                const labels = document.querySelectorAll('label');
                for(const label of labels) {
                    if(label.textContent.trim() === 'Status') {
                        const next = label.nextElementSibling;
                        return next ? next.textContent.trim() : '';
                    }
                }
                return '';
            }).catch(() => '');

            address = await page.evaluate(() => {
                const labels = document.querySelectorAll('label');
                for(const label of labels) {
                    if(label.textContent.includes('Principal Address')) {
                        const next = label.nextElementSibling;
                        return next ? next.textContent.trim().replace(/\s+/g, ' ') : '';
                    }
                }
                return '';
            }).catch(() => '');

        } else {
            // Search results page — find row matching doc number
            const result = await page.evaluate((docNum) => {
                const rows = document.querySelectorAll('table tr');
                for(const row of rows) {
                    const cells = row.querySelectorAll('td');
                    if(cells.length >= 3) {
                        const docCell = cells[1] ? cells[1].textContent.trim() : '';
                        if(docCell === docNum) {
                            return {
                                name:   cells[0] ? cells[0].textContent.trim() : '',
                                status: cells[2] ? cells[2].textContent.trim() : ''
                            };
                        }
                    }
                }
                return null;
            }, doc).catch(() => null);

            if(result) {
                companyName = result.name;
                status      = result.status;
            }
        }

        await browser.close();

        if(!companyName) {
            return res.json({ success: true, data: { found: false, status: 'not_found', message: `No business found with Document Number "${doc}".` } });
        }

        const rawStatus = status.toUpperCase();
        const isActive  = rawStatus.includes('ACTIVE') && !rawStatus.includes('INACT');

        return res.json({
            success: true,
            data: {
                found:           true,
                is_active:       isActive,
                company_name:    companyName,
                company_address: address,
                status:          rawStatus,
                doc_number:      doc,
                message:         isActive
                    ? `Verified: ${companyName} — ${rawStatus}`
                    : `${companyName} status is ${rawStatus}. Only ACTIVE businesses may register.`
            }
        });

    } catch(err) {
        if(browser) await browser.close().catch(() => {});
        console.error('Puppeteer error:', err.message);
        return res.json({ success: false, error: 'Verification service error. Please try again.' });
    }
});

app.listen(PORT, () => console.log(`Sunbiz service running on port ${PORT}`));
