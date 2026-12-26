import { useRef, useState } from "react";
import { Link } from "react-router";
import { ArrowRight, Plus, X } from "lucide-react";
import { Header } from "./landing/Header";
import { Footer } from "./landing/Footer";
import "./landing-page.css";
import "./swag-catalogs.css";

import books from "./lookbooks.json";
import { RequestDemoForm } from "@/features/request-demo/RequestDemoForm";

const questions = [
  [
    "What’s inside each lookbook?",
    "Each guide pairs a theme with product ideas and branding tips. Open a card and complete the enquiry form to download its PDF.",
  ],
  [
    "Are the lookbooks free to browse?",
    "Yes. Each PDF is free. Fill out the form for the guide you want. No account is required.",
  ],
  [
    "How do I order items from a lookbook?",
    "Follow the product link in your downloaded PDF. For a custom kit, contact ShelfMerch with your quantity, budget and delivery date.",
  ],
];
const photo = (id: string) => `/images/lookbooks/${id}.jpg`;
export default function SwagCatalogs() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [{ id, title }, select] = useState(books[0]);
  return (
    <div className="shelf-landing">
      <title>Swag Catalogs & Lookbooks | ShelfMerch</title>
      <Header />
      <main className="lookbooks">
        <section className="lb-hero">
          <img className="lb-left" src={photo("left")} alt="" />
          <img className="lb-cap" src="/images/lookbooks/cap.png" alt="" />
          <img className="lb-right" src={photo("right")} alt="" />
          <h1>
            Swag for every occasion.
            <br />
            Explore <em>ShelfMerch lookbooks.</em>
          </h1>
          <p>
            From a new teammate’s first day to your biggest event, find branded gifts people will
            use long after the occasion.
          </p>
          <img
            className="lb-center"
            src={photo("welcome-kit")}
            alt="ShelfMerch welcome kit with a sweatshirt, bottle, notebook and pin"
          />
        </section>
        <div className="lb-wrap">
          <small>All catalogs</small>
          <h2>Explore all lookbooks</h2>
          <div className="lb-grid">
            {books.map((book) => (
              <button
                key={book.id}
                onClick={() => {
                  select(book);
                  dialog.current?.showModal();
                }}
              >
                <img loading="lazy" src={photo(book.id)} alt="" />
                <span className="lb-caption">
                  <span>
                    {book.title}
                    {book.id === "team" ? " Swag Catalog" : " Catalog"}
                  </span>
                  <ArrowRight strokeWidth={1.4} aria-hidden="true" />
                </span>
              </button>
            ))}
          </div>
          <section className="lb-sample">
            <div>
              <small>Sample pack</small>
              <h2>See your swag up close</h2>
              <p>
                Want to check the fabric, colours or print finish before a larger order? Ask our
                team about sample options.
              </p>
              <Link to="/request-demo">
                Request a sample <ArrowRight />
              </Link>
            </div>
            <img
              loading="lazy"
              src={photo("sample")}
              alt="A sample pack with a bottle, notebook and folded T-shirt"
            />
          </section>
          <small>ShelfMerch FAQs</small>
          <div className="lb-row">
            <h2>Questions? We’ve got answers.</h2>
            <Link to="/contact-us">
              Contact us <ArrowRight />
            </Link>
          </div>
          {questions.map(([q, a]) => (
            <details key={q}>
              <summary>
                {q}
                <Plus />
              </summary>
              <p>{a}</p>
            </details>
          ))}
        </div>
        <dialog
          ref={dialog}
          aria-labelledby="lb-title"
          onClose={() => {
            dialog.current?.scrollTo(0, 0);
            dialog.current?.querySelector(".lb-form")?.scrollTo(0, 0);
          }}
        >
          <button
            className="lb-close"
            aria-label="Close guide"
            onClick={() => dialog.current?.close()}
          >
            <X />
          </button>
          <div className="lb-download">
            <section className="lb-preview">
              <img src={photo(id)} alt="" />
              <img src={photo("left")} alt="" />
              <img src={photo("welcome-kit")} alt="" />
            </section>
            <section className="lb-form" key={id}>
              <h2 id="lb-title">Download catalog <span aria-hidden="true">✨</span></h2>
              <p>Enter your details to get the {title} PDF.</p>
              <RequestDemoForm
                key={id}
                catalogId={id}
                idPrefix="catalog"
                titleId="catalog-form"
                showHeading={false}
                submitLabel="Download PDF"
              />
            </section>
          </div>
        </dialog>
      </main>
      <Footer />
    </div>
  );
}
