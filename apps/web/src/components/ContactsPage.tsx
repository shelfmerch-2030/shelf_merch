import { ArrowUpRight, Mail, MessageCircle, Phone } from "lucide-react";
import { Link } from "react-router";
import "./landing-page.css";
import "./contacts-page.css";
import { Header } from "./landing/Header";
import { Footer } from "./landing/Footer";
import { MerchPlan } from "./landing/MerchPlan";
import { Offerings } from "./landing/Offerings";
import { Production } from "./landing/Production";
import { Testimonials } from "./landing/Testimonials";
import { buildRequestDemoWhatsAppHref } from "@/features/request-demo/model";

function ContactsHero() {
  return (
    <section className="contact-intro" id="top" aria-labelledby="contacts-title">
      <div className="contact-intro__inner">
        <div className="contact-copy">
          <span>Contact us</span>
          <h1 id="contacts-title">
            Let&rsquo;s talk <em>merch.</em>
          </h1>
          <p>Need ideas for a welcome kit or help with an order? Talk to the ShelfMerch team.</p>
          <div className="contact-actions">
            <a
              href={buildRequestDemoWhatsAppHref(
                "Hi ShelfMerch, I have a question about merchandise.",
              )}
              target="_blank"
              rel="noopener noreferrer"
            >
              <MessageCircle size={20} aria-hidden="true" />
              Chat on WhatsApp
            </a>
            <Link to="/request-demo">
              Book a demo <ArrowUpRight size={19} aria-hidden="true" />
            </Link>
          </div>
          <address>
            <a href="mailto:support@shelfmerch.com">
              <Mail size={20} aria-hidden="true" />
              support@shelfmerch.com
            </a>
            <a href="tel:+918887222888">
              <Phone size={19} aria-hidden="true" />
              +91 88872 22888
            </a>
            <small>Monday to Friday, 9 AM to 6 PM IST</small>
          </address>
        </div>
        <img
          src="/images/landing/contact-team.jpg"
          alt="A woman in a ShelfMerch sweatshirt holding a yellow phone and colourful parcels"
        />
      </div>
    </section>
  );
}

export default function ContactsPage() {
  return (
    <div className="shelf-landing public-contact">
      <title>Contact Us | ShelfMerch</title>
      <Header />
      <main>
        <ContactsHero />
        <div id="products">
          <Offerings />
        </div>
        <div id="how-it-works">
          <Production />
        </div>
        <MerchPlan />
        <div id="reviews">
          <Testimonials />
        </div>
      </main>
      <Footer />
    </div>
  );
}
