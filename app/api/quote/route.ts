import { NextResponse } from "next/server";
import { site } from "@/lib/site";
import { measurementContext } from "@/lib/measurement";
import { readQuoteRequest, QuoteRequestError, type QuotePayload, type QuoteAttachment } from "@/lib/quote-request";

export const runtime = "nodejs";

type StoredQuote = QuotePayload & {
  id: string;
  submittedAt: string;
};

const localQuoteSubmissions: StoredQuote[] = [];
const quoteSubmissionError = `We could not submit your quote right now. Please call ${site.phone} or email ${site.email}.`;
const canStoreLocally = process.env.NODE_ENV !== "production";

export async function POST(request: Request) {
  try {
    const { payload, attachments } = await readQuoteRequest(request);

    const submission: StoredQuote = {
      id: crypto.randomUUID().slice(0, 8).toUpperCase(),
      submittedAt: new Date().toISOString(),
      name: payload.name!.trim(),
      phone: payload.phone!.trim(),
      email: payload.email?.trim() ?? "",
      suburb: payload.suburb!.trim(),
      service: payload.service!.trim(),
      message: payload.message?.trim() ?? "",
      source: payload.source?.trim() ?? "Website quote form"
    };

    let stored = false;
    let emailed = false;

    if (canStoreLocally) {
      try {
        storeQuote(submission);
        stored = true;
      } catch (error) {
        console.error("Quote storage failed", error);
      }
    }

    try {
      emailed = await sendQuoteEmail(submission, attachments);
    } catch {
      console.error("Quote email failed", { referenceId: submission.id });
      // A configured provider failure must be visible even in development.
      return NextResponse.json({ error: quoteSubmissionError }, { status: 502 });
    }

    if (attachments.length && !emailed) return NextResponse.json({ error: quoteSubmissionError }, { status: 503 });

    if (!stored && !emailed) {
      return NextResponse.json(
        {
          error: quoteSubmissionError
        },
        { status: 500 }
      );
    }

    const context=measurementContext(request.headers.get("x-forwarded-host")??request.headers.get("host")??"",submission.source==="Homepage quote form"?"/":"/contact/");
    if(emailed && context && request.headers.get("dnt")!=="1" && request.headers.get("sec-gpc")!=="1")console.info("site_measurement",JSON.stringify({event:"quote_accepted",...context}));
    return NextResponse.json({
      ok: true,
      referenceId: submission.id,
      message:
        emailed
          ? "Your free quote request has been received. We will review it and get back to you as soon as possible."
          : "Saved locally for development only. Email delivery is not configured."
    });
  } catch (error) {
    if (error instanceof QuoteRequestError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error("Quote submission failed");

    return NextResponse.json(
      {
        error: quoteSubmissionError
      },
      { status: 500 }
    );
  }
}

function storeQuote(submission: StoredQuote) {
  localQuoteSubmissions.push(submission);
  console.info("Local quote submission received", {
    referenceId: submission.id,
    totalLocalSubmissions: localQuoteSubmissions.length
  });
}

async function sendQuoteEmail(submission: StoredQuote, attachments: QuoteAttachment[]) {
  const resendApiKey = process.env.RESEND_API_KEY;

  if (!resendApiKey) {
    return false;
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${resendApiKey}`,
      "Content-Type": "application/json"
    },
    signal: AbortSignal.timeout(20000),
    body: JSON.stringify({
      from: process.env.QUOTE_FROM_EMAIL ?? "Grade A Plumbing Quotes <onboarding@resend.dev>",
      to: [site.email, "zenn@gradeaplumbing.store"],
      reply_to: submission.email || undefined,
      attachments: attachments.length ? attachments : undefined,
      subject: `New free quote request from ${submission.name}`,
      text: [
        `Reference: ${submission.id}`,
        `Submitted: ${submission.submittedAt}`,
        `Source: ${submission.source}`,
        `Name: ${submission.name}`,
        `Phone: ${submission.phone}`,
        `Email: ${submission.email || "Not provided"}`,
        `Suburb: ${submission.suburb}`,
        `Service: ${submission.service}`,
        `Message: ${submission.message || "No message provided"}`,
        `Attachments: ${attachments.map(file => file.filename).join(", ") || "None"}`
      ].join("\n"),
      html: `
        <h2>New Grade A Plumbing quote request</h2>
        <p><strong>Reference:</strong> ${escapeHtml(submission.id)}</p>
        <p><strong>Submitted:</strong> ${escapeHtml(submission.submittedAt)}</p>
        <p><strong>Source:</strong> ${escapeHtml(submission.source ?? "")}</p>
        <p><strong>Name:</strong> ${escapeHtml(submission.name)}</p>
        <p><strong>Phone:</strong> ${escapeHtml(submission.phone)}</p>
        <p><strong>Email:</strong> ${escapeHtml(submission.email || "Not provided")}</p>
        <p><strong>Suburb:</strong> ${escapeHtml(submission.suburb)}</p>
        <p><strong>Service:</strong> ${escapeHtml(submission.service)}</p>
        <p><strong>Message:</strong><br>${escapeHtml(submission.message || "No message provided").replace(/\n/g, "<br>")}</p>
        <p><strong>Attachments:</strong> ${escapeHtml(attachments.map(file => file.filename).join(", ") || "None")}</p>
      `
    })
  });

  if (!response.ok) {
    throw new Error("Quote notification was rejected.");
  }

  return true;
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
