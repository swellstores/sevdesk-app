import { findByKey, invoiceKey } from "./lib/documents";
import { awaitsShipment } from "./lib/invoice";
import type { SwellRecord } from "./lib/invoice";
import { claimInvoice } from "./lib/process";
import { invoicesUnpaid } from "./lib/settings";
import { handleEvent } from "./lib/start";

export const config: SwellConfig = {
  description: "Record the sevdesk invoice for an unpaid order whose payment terms count from its first shipment, when it ships, and start its run",
  model: {
    events: ["shipment.created", "shipment.updated"],
    // A draft or canceled shipment hasn't shipped
    conditions: { $settings: { connection: { enabled: true } }, draft: { $ne: true }, canceled: { $ne: true } },
  },
};

/**
 * Wholesale Desk can count an order's net days from its first shipment: the order is placed
 * without a due date (`due_from: "shipment"`), which Wholesale Desk sets on this same event.
 * Such an order is left alone when placed (functions/invoice-unpaid-order.ts) and invoiced
 * here, once it has one.
 */
export default async function (req: SwellRequest) {
  return handleEvent(req, async (ctx) => {
    const orderId = req.data.order_id as string | undefined;
    if (!orderId || req.data.draft === true || req.data.canceled === true) {
      return undefined;
    }
    const order = (await ctx.swell.get(`/orders/${orderId}`)) as SwellRecord | null;
    if (
      !order?.id ||
      order.paid === true ||
      !invoicesUnpaid(ctx.settings, order.billing?.method) ||
      order.$app?.wholesale_desk?.due_from !== "shipment"
    ) {
      return undefined;
    }
    // Only ever creates the invoice: a later shipment, a tracking number say, leaves its record alone (a draft
    // invoice would otherwise be read again each time)
    if (await findByKey(ctx.swell, invoiceKey(orderId))) {
      return undefined;
    }
    if (awaitsShipment(order)) {
      // Thrown, so Swell runs the event again once Wholesale Desk has had its turn
      throw new Error(`Order ${order.number || orderId} has no due date from its shipment yet`);
    }
    return claimInvoice(ctx, orderId, String(req.data.$event?.type || "shipment.created"), false);
  });
}
