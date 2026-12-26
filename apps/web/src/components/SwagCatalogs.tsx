import { useRef, useState } from "react";
import { Link } from "react-router";
import { ArrowRight, Check, Download, Plus, X } from "lucide-react";
import { Header } from "./landing/Header";
import { Footer } from "./landing/Footer";
import "./landing-page.css";
import "./swag-catalogs.css";

import books from "./lookbooks.json";
import { RequestDemoForm } from "@/features/request-demo/RequestDemoForm";

const questions = [
  [
    "Who is the playbook for?",
    "It’s designed for HR and marketing teams planning employee gifts, events and customer campaigns in India.",
  ],
  [
    "Is the playbook free?",
    "Yes. Complete the download form to get the PDF. You don’t need an account.",
  ],
  [
    "How do I order a custom kit?",
    "Contact ShelfMerch with your quantity, budget and delivery date. Our team can help you choose products and branding options.",
  ],
];
const photo = (id: string) => `/images/lookbooks/${id}.jpg`;
export default function SwagCatalogs() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [{ id, title, accent }, select] = useState(books[0]);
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
            Swag for Every Occasion –
            <br />
            Explore the <em>2027 Swag Playbook</em>
          </h1>
          <p>
            From welcome kits for new teammates to giveaways for your biggest events, find branded
            gifts people will keep using long after the occasion.
          </p>
          <img
            className="lb-center"
            src={photo("welcome-kit")}
            alt="ShelfMerch welcome kit with a sweatshirt, bottle, notebook and pin"
          />
        </section>
        <div className="lb-wrap">
          {books.map((book) => (
            <article className="lb-feature" key={book.id}>
              <div className="lb-cover">
                <img src={photo(book.id)} width="960" height="1200" alt="" />
              </div>
              <div className="lb-copy">
                <small>{book.edition} · {book.pages} pages · PDF</small>
                <h2>{book.title} <em>{book.accent}</em></h2>
                <p>{book.description}</p>
                <ul>
                  {book.highlights.map((item) => (
                    <li key={item}><Check size={19} aria-hidden="true" />{item}</li>
                  ))}
                </ul>
                <button
                  type="button"
                  aria-haspopup="dialog"
                  onClick={() => {
                    select(book);
                    dialog.current?.showModal();
                  }}
                >
                  <Download size={20} aria-hidden="true" /> Download PDF
                </button>
              </div>
            </article>
          ))}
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
            <div className="lb-preview">
              <img src={photo(id)} alt="" />
            </div>
            <section className="lb-form" key={id}>
              <h2 id="lb-title">Download playbook</h2>
              <p>Enter your details to get the {title} {accent} PDF.</p>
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
