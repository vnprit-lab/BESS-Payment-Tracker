# BESS Payment & LC Tracker

A shared web app for the daily BESS payment tracker:

- **Overview**: Advances and LCs, split into requested, issued, pending and on hold.
- **Cells & Containers**: vendor-wise advances and LCs, one tab for cells and one for containers.
- **LC Tracker**: enter a BL date or trigger date and see the due date, month and bank. Includes a month × bank table.
- **All Requests**: every payment line, searchable, exportable to Excel.
- **Upload & History**: upload the daily .xlsx. Lines update in place and never duplicate.
- **Email login**: only people you add can see anything.

It runs on two free services: **GitHub Pages** hosts the website and **Supabase** holds the database and logins.

---

## Part 1: Database and login (Supabase, about 10 minutes)

1. Go to <https://supabase.com>, sign up, and click **New project**.
   Pick any name (for example `bess-tracker`), set a database password (save it somewhere) and choose the region closest to you (Mumbai if offered). Wait about 2 minutes for it to finish.
2. Open **SQL Editor** in the left menu, then **New query**.
3. Open `supabase/schema.sql` from this project, copy all of it and paste it in.
4. **Important:** near the bottom, change `you@yourcompany.com` to the email you'll sign in with.
5. Click **Run**. You should see "Success. No rows returned".
6. Go to **Authentication → Sign In / Providers** (on some dashboards, **Authentication → Providers → Email**):
   - Keep **Email** enabled.
   - Turn **off** "Confirm email". Supabase's built-in mailer is heavily rate-limited, and your access list already controls who can see data.
7. Go to **Project Settings → API** (on some dashboards, **Project Settings → API Keys**) and copy two values:
   - **Project URL**, which looks like `https://abcdefgh.supabase.co`
   - the **anon public** key (or the **Publishable key** starting with `sb_publishable_`). Either works.
   Never use the `service_role` or secret key here.

## Part 2: Put the code on GitHub

1. On <https://github.com> click **+ → New repository**. Name it `bess-tracker`, set it to **Public** (free GitHub Pages needs a public repo; your data stays private in Supabase), and click **Create repository**.
2. On the new repo page click **uploading an existing file**.
3. Drag in **everything inside** this project folder, keeping the folders:
   ```
   index.html
   README.md
   .nojekyll
   assets/css/app.css
   assets/js/app.js
   assets/js/config.js
   assets/js/data.js
   assets/js/logic.js
   supabase/schema.sql
   ```
   Click **Commit changes**.

   *Prefer pasting?* Use **Add file → Create new file** for each one. Type the full path in the name box (for example `assets/js/app.js`). GitHub creates the folders when you type the `/`. Paste the contents, then commit. Repeat for every file.
4. Open `assets/js/config.js` on GitHub, click the pencil icon, paste your **Project URL** and **anon/publishable key** between the quotes, and commit.

## Part 3: Turn on the website

1. In the repo, open **Settings → Pages**.
2. Under **Build and deployment → Source** choose **Deploy from a branch**, then branch **main**, folder **/ (root)**, and **Save**.
3. After 1 or 2 minutes, the page shows your link, for example `https://yourname.github.io/bess-tracker/`.
4. Back in Supabase, go to **Authentication → URL Configuration** and set **Site URL** to that link.

## Part 4: First sign-in

1. Open your link and click **Create your account**.
2. Use the same email you put in the SQL file and choose a password (8+ characters).
3. You're in as **admin**.

## Part 5: Add your team

1. Go to **Settings → Team access**, type a colleague's email, pick a role and click **Add**:
   - **Viewer** sees everything.
   - **Editor** also uploads files, edits LCs and corrects statuses.
   - **Admin** also manages people and settings.
2. Send them the link. They click **Create your account** with that email.

Anyone who signs up without being on this list only sees a "not on the list yet" page. The database itself refuses to show them data. It's not just the screen hiding it.

---

## Daily use

1. Download the payment tracker as usual.
2. Open **Upload & History** and drop the file in.
3. Check the preview (new / changed / unchanged / not in this file), then click **Save**.

**How lines are matched:** each line is identified by *PO number + payment type + invoice/PI number* (plus a counter when the same PI has several lines). Uploading the same file twice changes nothing. A line whose amount or remarks changed is updated in place. A line that disappears from the file stays in the tracker, flagged "not in latest file".

**How "issued" vs "pending" is decided** (every line's detail panel explains its own status):

| Situation | Status |
|---|---|
| Payment Status says Paid, or a UTR / payment date is filled | Issued |
| LC with an LC number or LC issue date entered in the LC Tracker | Issued |
| Line is on the **Pending** sheet | Pending |
| Marked hold (status or remarks) | On Hold |
| Advance on the BESS sheet, empty status, not on Pending sheet | Issued *(changeable in Settings)* |
| LC on the BESS sheet, no LC details entered yet | Pending *(changeable in Settings)* |

Any line can be corrected by hand from its detail panel. Uploads never overwrite a hand correction.

## LC Tracker

- The **calculator** at the top works on its own: BL date or trigger date + usance days gives the due date, month, weekday and days left.
- Click any LC in the table to enter the **LC number, bank, BL date, trigger date**. Usance days are read from the payment terms automatically (for example "90% LC WITH 60 DAYS USANCE" gives 60). You can override them.
- **Due date = trigger date (if entered, otherwise BL date) + usance days.**
- **Add LC** creates an LC that isn't in the sheet.
- The **month × bank** table and chart show what falls due when, and with which bank.
- Tick old LCs that were already opened and click **Mark selected as issued** to clean up history in one go.

## Grouping cells and containers

Lines are grouped by keywords in **Item Description**. Admins can change the keywords under **Settings** and click **Preview grouping** to check the result before saving.

## Changing things later

Edit a file on GitHub (pencil icon), then commit. The site updates in about a minute. Press Ctrl+F5 if you still see the old version.
