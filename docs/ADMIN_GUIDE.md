# Admin guide

This guide is for the store owner and staff. Open `https://<your-domain>/admin` and sign in with your work account. The menu only shows what your role can use (see [ROLES.md](ROLES.md)).

## Daily routine (10 minutes)

1. **Dashboard.** Check today's sales and the orders waiting on you. Also check COD cash still to collect, low or expiring stock, pending approvals and reminders due today.
2. **Orders.** Work through the *Placed* and *Confirmed* tabs: pack → *Out for delivery* → *Delivered*.
3. **WhatsApp inbox.** Reply to customers. Free-text replies are possible for 24 hours after the customer's last message.
4. **Approvals.** Approve or reject refunds, campaign sends and merges that staff or your AI assistant prepared.
5. **Inventory → Low stock.** Re-order anything that is low or close to expiry.

## Orders

**Order lifecycle**

`Awaiting payment` (online orders only) → `Placed` → `Confirmed` → `Packed` → `Out for delivery` → `Delivered` → `Completed`

Store-pickup orders show *Ready for pickup* instead of *Out for delivery* and *Collected* instead of *Delivered*, on this panel, the customer's order page and their WhatsApp updates. Marking an order *Ready for pickup* tells the customer they can come. A pickup order can be marked *Collected* any time after it is confirmed. A walk-in sale handed over at the counter needs only **Confirm order** → **Mark collected**.

From most states you can also *Cancel*. Delivered orders can move to *Return requested* → *Returned*.

**Moving an order**
- Open the order and use the buttons at the top. Only valid next steps are shown. Each move is recorded in the timeline with your name, the time and your note.
- If a colleague changed the order while you had it open, you'll see *"order changed — reload"*. Reload and try again. Nothing is lost.
- Cancelling or returning puts the stock back automatically, unless you untick *restock* (for example, for damaged returns). A new purchase of the same item replaces any older reminder for it.

**Getting paid and refunding**
- **Cash on delivery.** When the money is collected, click *Record COD collection* and enter the amount. Collecting more than is due is refused.
- **Refunds.**
  1. Click *Refund*, enter the amount and reason, and click *Preview*.
  2. Operations staff can only *request* a refund. The owner or admin approves it in **Approvals**, and the refund then executes exactly once. Razorpay payments are refunded to the original method automatically. Cash or UPI refunds are recorded for your accounts.

**Prescriptions**
- An order with prescription items stays in *Placed* until someone with prescription-review rights approves the prescription.
- The customer uploads it from their order link. If they sent it on WhatsApp or brought it to the shop, use *Upload prescription* on the order.
- An approval is refused if no prescription is on file. Rejecting cancels the order.

**Other order tools**
- **Invoice.** Opens a printable GST invoice. Use your browser's *Print → Save as PDF*.
- **Phone and walk-in orders.** Use **Orders → New order**. Search for the customer or add them (the same mobile number is never duplicated), pick the products, and choose pickup or delivery. For walk-ins paid at the counter, choose the payment method and tick *paid in full*.

## Products and stock

**Creating a product**
- **Products → New product.** Fill in the name, category, brand and pet type, then the description, GST rate and HSN code.
- **Variants.** Each size or flavour is a variant with its own SKU, price, MRP, low-stock threshold and maximum quantity per order.
- **Images.** These are shrunk automatically before upload.
- **Medicine class.**
  - Ordinary products need nothing special.
  - OTC, prescription and restricted items can only be published after the owner turns on regulated sales in Settings → Compliance.
  - *Unclassified* items can never be sold.
- **Refill reminder rule.** For consumables such as food or litter, enter how many days a pack lasts and how many days before that to remind. Example: 30 days, remind 3 days early. You can set a rule for all pack sizes or override it per pack size, and pick which approved reminder template to use. Customers who agreed to reminders then get a WhatsApp nudge in the morning, Indian time.
- **Publishing.** Keep a product as *Draft* until it is ready, then *Publish*. *Archive* hides it but keeps its history.

**Stock**
- Stock never changes silently. Use **Inventory → Adjust stock** with a reason: receive a delivery (enter batch and expiry for perishables), correct a count, or write off damage.
- Every change appears under *Movements*.

**Bulk changes**
- Use **Import / export**. Download the products CSV, edit it in Excel or Google Sheets, then import it.
- The import always shows a *preview* first, listing what will be created or updated and any row errors. Nothing changes until you click *Apply*.

## Customers

- **Finding customers.** Search by name or mobile. Filter by tags, groups, pet type, order history, spend, city or consent. Save useful filters as segments, for example "Dog owners, no order in 60 days".
- **Customer page.** Profile, addresses, pets, tags, groups, orders, reminders and WhatsApp consent.
- **Consent.**
  - You can always turn a message type **off** for a customer.
  - Turning one **on** needs a note of how the customer agreed, for example "asked in shop on 5 Jan to get offers". Without real permission, don't do it.
- **Merge.** Use this when the same person appears twice (for example, an old landline record). Preview first. The merge is done after approval.
- **Erase.** Use this when a customer asks you to delete their data. Their personal details are removed. Past invoices stay for tax records.

## Reminders

- **How they are created.** Reminders are created automatically when an order with a reminder rule is delivered, if the customer said yes to reminders.
- **Tabs.** *Due today* and *Scheduled* show what's coming. Medicine reminders appear under *Internal review*. They are never sent to the customer automatically; call or message them yourself.
- **Changing a reminder.** You can reschedule, pause or cancel any reminder. If the customer replies **STOP REMINDERS**, all their reminders stop immediately.

## WhatsApp

- **Templates.** Messages you start, such as order updates, reminders and offers, must use a template approved by Meta. Create the template in WhatsApp Manager with the same name and variables, wait for approval, then mark it *approved* in **Templates**.
- **Inbox.** Shows conversations. Inside the 24-hour window you can type a normal reply. Outside it, the reply box is locked.
- **Campaigns** (offers to customers who agreed to marketing):
  1. **New campaign.** Choose an approved marketing template, the audience and an optional budget cap.
  2. **Preview.** See how many people will get it, how many are excluded and why, and the estimated cost.
  3. **Test.** Sends to the store's own number first.
  4. **Confirm.** The owner or admin approves. Sending happens in small batches inside the send window (default 10 am – 8 pm). You can **Pause** at any time.
  5. **Report.** Shows sent, delivered, read, failed and opt-outs.

  Campaigns that feature medicines are blocked.
- **Message queue.** Shows every outgoing message.
  - *Dead* jobs failed permanently. Fix the cause, then *Retry*.
  - *Ambiguous* jobs may or may not have reached the customer. Check the chat before retrying, so the customer isn't messaged twice.

## Discounts and delivery

- **Discounts.** Create a coupon code (or an automatic discount) as a percent or fixed amount. You can set a maximum discount, a minimum order, dates, a total uses limit and a per-customer limit. Medicines are excluded automatically.
- **Free gifts.** In **Discounts → Gifts**, click **New free gift**, search for the product, pick its size and set the minimum order. The gift is added at ₹0 to every order that qualifies, on the website and in staff orders, and shows as *Free gift* on the order and invoice. The minimum is checked after discounts, without the delivery fee. Each order gets one gift: the one with the highest minimum it reaches. Gifts use stock; when one runs out, orders go through without it. Medicines cannot be gifts.
- **Visitor areas.** Shows the PIN codes outside your enabled delivery zones that the website is opened from, so you can see where to deliver next. Visits from inside an enabled zone are not saved, so with an all-India zone the list stays empty. Each PIN code has one row whose counts go up. *Visits* are estimates from the internet connection and are often another city on mobile data. PIN codes entered by customers are exact. A PIN code not seen for 180 days is removed.
- **Delivery zones.** Each zone has a list of PIN codes, a delivery fee, a free-delivery threshold, a minimum order, whether COD is allowed, and delivery time windows. Customers outside every zone can still choose store pickup, if pickup is enabled in Settings → Checkout.

## Approvals

These actions wait here for the owner or admin:
- refunds
- campaign sends
- customer merges
- bulk archiving
- sensitive settings proposed by an admin or an AI assistant

Each card shows exactly what will happen: the amount, the audience size and cost, or the settings diff. The request can't be changed after it was created. **Approve** executes it immediately (you can add a note). **Reject** discards it and needs a reason, which is kept with the request. Requests expire if nobody acts in time.

## Settings

- **Store.** Name, address, GSTIN, phone, WhatsApp number and hours. These appear on invoices and the contact page.
- **Policies.** Privacy, terms, shipping and returns text shown on the website.
- **Checkout.** COD and online payments on/off, store pickup and its address, the payment hold time (how long unpaid online orders keep stock) and the maximum quantity per line.
- **Messaging.** Send window, daily cap and message rates for cost estimates. It also holds how AI-initiated risky actions are confirmed; keep this on *admin panel*.
- **Compliance (owner only).** Regulated sales, medicine messaging and the prescription gate. Talk to your advisor before turning anything on (see [COMPLIANCE.md](COMPLIANCE.md)).

## Staff and AI access

- **Staff users (owner).** Add a person's work email and choose a role. Disable them when they leave; their AI connections stop working too.
- **Connecting an AI assistant.**
  1. Go to **AI / MCP access** and copy the server URL.
  2. In Claude, open *Settings → Connectors → Add custom connector* and paste the URL.
  3. Sign in, then tick only the scopes you need. Leave *See full phone numbers* unticked unless the assistant really needs it.
  4. The assistant can then answer questions ("what sold best this week?", "which products are low?") and prepare actions. Risky actions still come to **Approvals**.
  5. Revoke a connection at any time from the same page.
- **Audit log.** Records who did what, when and from where: staff, AI assistant, customer or system. Use it to answer "who changed this?".

## If something goes wrong

| Problem | What to do |
|---|---|
| Customer paid online but the order still says *Awaiting payment* | Wait 10 minutes; the system checks with Razorpay automatically. If it still shows unpaid, open the order and check the Payments panel. |
| A product shows *Out of stock* but you have it | Do **Inventory → Adjust stock → Receive**. Unpaid online orders also hold stock until they expire. |
| WhatsApp messages not going out | Check **Message queue**. *Skipped* usually means no consent or outside the send window. *Dead* means a template or number problem. |
| Wrong settings saved | The audit log shows the old value. Change it back in Settings. |
| Need to undo a bad bulk import | Ask your developer to restore the database to before the import (see DEPLOYMENT.md → Backups). |
