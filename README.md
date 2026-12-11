# Invoice Management & Client CRM Suite

A 100% offline, privacy-first Enterprise Tax Invoice Billing, Customer Khata & Client Relationship CRM application designed for mobile (Android APK / PWA) and laptop (Windows .EXE / Desktop App).

---

## 📁 Project Structure

* **[release/](release/)** — Ready-to-distribute folder containing `Vyapar-Sathi-v2.1.2.exe`, `Vyapar-Sathi-v2.1.2.apk`, `index.html`, and all runtime web/asset files.
* **[web/](web/)** — Web app source (`index.html`, `*.js`, `manifest.json`, `service-worker.js`, and `assets/`).
* **[android/](android/)** — Android WebView wrapper project.
* **[desktop/](desktop/)** — Windows `.exe` launcher C# source.
* **[licensing/](licensing/)** — Cloudflare Worker and portable Access Manager for device activation.
* **[scripts/](scripts/)** — Local dev server (`Start-App.bat`, `server.js`) and activation helper (`Enable-Device-Activation.ps1`).

---

## 💻 For Your Laptop / PC (.EXE Application)

You do **not** need an APK on your laptop. Windows cannot run `.apk` files directly.

Instead, a native Windows launcher is included inside **[release/](release/)**:
👉 **[release/Vyapar-Sathi-v2.1.2.exe](release/Vyapar-Sathi-v2.1.2.exe)**

* **`Vyapar-Sathi-v2.1.2.exe` is completely standalone** (it embeds the self-contained app inside the `.exe`), so you can run just `Vyapar-Sathi-v2.1.2.exe` on its own from anywhere without needing `index.html` or any extra files next to it.
* It launches directly in **Dedicated Desktop App Mode** (no browser tabs, no URL bar, full screen).
* You can create a desktop shortcut or pin it to your Windows Taskbar.

---

## 📱 For Your Mobile (Android APK / Native App)

You can install the prebuilt **[release/Vyapar-Sathi-v2.1.2.apk](release/Vyapar-Sathi-v2.1.2.apk)** or build from source:

### Method 1: Instant Native Install via Phone Browser (No APK signing issues)
1. Double-click `scripts/Start-App.bat` on your PC.
2. Open Chrome on your phone and enter the Mobile URL printed in the terminal (or tap "Add to Home screen" on `web/index.html`).
3. Tap **"Install App"** when the popup appears at the bottom.
4. Android installs it as a standalone app in your phone's App Drawer with its own icon.

### Method 2: Build Standalone `.apk` File
1. Open the included **[android/](android/)** project folder in **Android Studio** and click **Build > Build APK**.
2. **OR** build via Gradle from `android/` and sign the release APK.

---

## 🧾 Excel Formulas & Calculation Logic

The app implements the exact formulas from your Annapurna Trading Company Excel sheet:

| Item / Field | Formula / Logic |
| :--- | :--- |
| **Size Multiplication** | When `Size 1` and `Size 2` are entered, $\text{Quantity} = \text{Size 1} \times \text{Size 2} \times (\text{Pcs} \parallel 1)$ (for `sqft` / area units) |
| **Pcs Unit Selection** | When `per` is set to `pcs`, $\text{Quantity} = \text{Pcs}$ directly |
| **Row Amount** | `Quantity × Rate` |
| **Sub Total** | Sum of all row amounts ($\sum \text{Amount}$) |
| **CGST @ 9%** | `Sub Total × 0.09` (9% Central GST) |
| **SGST @ 9%** | `Sub Total × 0.09` (9% State GST) |
| **Round Off** | Auto-calculated to nearest whole rupee, or manual $(+/-)$ offset |
| **Total Amount** | `Sub Total + CGST + SGST + Round Off` |
| **Rupes (in words)** | Automatically converted into Indian currency format (e.g., *"Rupees Five Thousand Nine Hundred Only"*) |

---

## ⚡ Zero Restrictions (All Header Fields are 100% Optional)

As requested, **no fields are required or mandatory**:
- **Buyer (Bill to)**: Optional (can be left blank or unnamed)
- **Invoice No**: Optional (auto-increments like `ATP104`, editable, or blank)
- **Date**: Optional (defaults to today's date)
- **Address**: Optional
- **Place of Supply**: Optional
- **Transportation Mode**: Optional
- **GSTIN**: Optional
- **Vehicle No**: Optional

Bills can be created, saved, printed, and shared even if only items are entered.

---

## 📊 Features

### 1. Bill Management
- **Search & Filter**: Search invoices by Buyer name, Invoice number, Vehicle number, or Date.
- **Payment Status**: Track bills as `Paid`, `Unpaid`, or `Partial`.
- **View & Print**: Authentic Tax Invoice layout matching the exact Annapurna Trading Company letterhead and declaration.
- **Save as PDF**: Print directly to PDF using your phone's native print engine.
- **Share to WhatsApp**: 1-tap sharing of formatted invoice summaries directly to clients.
- **Edit & Duplicate**: Quickly modify past bills or duplicate recurring orders.
- **Delete**: Remove bills from the database.

### 2. Party Ledger (Khata Book)
- Tracks each customer/buyer automatically:
  - **Debit**: Invoiced amounts.
  - **Credit**: Payments received (Cash, UPI, Cheque, Bank Transfer).
  - **Net Balance**: Live outstanding dues or advance balances.
- **Record Payments**: Add cash/online payments against any party with date and reference notes.
- **Ledger Statement**: View, print, or share complete party account statements on WhatsApp.

---

## 🔒 100% Local Storage & Zero Digital Footprint Guide

### How Data is Stored
- All bills, items, customer ledgers, and company settings are stored **strictly in local device storage** (`localStorage` and `IndexedDB`).
- **Zero Cloud Sync**: No external servers, no tracking, no analytics, no third-party libraries.
- The app runs completely in offline mode.

---

### 🛡️ How to Delete Bills from File Manager with ZERO Digital Footprint

When you delete a standard file (such as an exported PDF or JSON backup) in Android or Windows, the operating system **does not erase the actual data** from the flash memory chip (NAND flash). It merely removes the directory pointer/inode, marking the space as "available". Anyone using recovery tools (like Recuva or DiskDigger) could potentially recover the file until new data overwrites it.

To achieve **complete, forensic zero-footprint deletion**, follow these steps:

#### Step 1: Use In-App Secure Shredding
1. Open the app and tap the **Privacy** tab at the bottom.
2. Tap **"Secure Overwrite & Shred All Bills (Zero Trace)"**.
3. The app executes a **DoD 3-pass cryptographic wipe**: it repeatedly overwrites the database memory sectors with random alphanumeric noise before destroying the keys. Once shredded, no browser storage recovery tool can extract old records.

#### Step 2: Deleting Exported Files from Android File Manager (PDFs / CSV / JSON)
If you exported bills to your phone's `Downloads` or `Documents` folder:
1. **Do NOT just use normal "Delete" or "Move to Trash"** in your stock file manager.
2. Install a free secure file shredder from Google Play (such as **AndroShredder** or **iShredder**).
3. Select the file (`Annapurna_Bills_...pdf` or `.json`) inside the shredder app.
4. Choose the **DoD 5220.22-M (3-pass)** or **Gutmann** shredding algorithm and tap **Shred**.
5. This overwrites every byte of that file multiple times with random zeroes and ones before unlinking it, making physical recovery impossible.

#### Step 3: Wipe Free Space on Phone Storage
1. Flash memory (NAND) uses wear leveling, meaning remnants of temporary files can linger in unused storage blocks.
2. In **AndroShredder** (or **Extirpater**), select **"Wipe Free Space"**.
3. This writes zeroes over all free space on your phone's internal storage, permanently sanitizing any residual fragments of old deleted invoices.

#### Step 4: Clear App Storage & Cache
When you want to remove all traces of the app itself:
1. Open Android **Settings > Apps > Annapurna Bill**.
2. Tap **Storage & Cache**.
3. Tap **Clear Storage** (Clear Data) followed by **Clear Cache**.
4. Uninstall the app.

