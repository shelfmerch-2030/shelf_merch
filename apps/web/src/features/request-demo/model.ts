export type DemoLeadFormValues = {
  fullName: string;
  companyName: string;
  companySize: string;
  industry: string;
  workEmail: string;
  mobileNumber: string;
  requirement: string;
};

export const requestDemoCompanySizes = [
  "1–10 employees",
  "11–50 employees",
  "51–200 employees",
  "201–500 employees",
  "501–1,000 employees",
  "1,001+ employees",
];

export const requestDemoIndustries = [
  "Education",
  "Financial Services",
  "Healthcare",
  "Hospitality and Travel",
  "Manufacturing",
  "Media and Entertainment",
  "Nonprofit",
  "Professional Services",
  "Retail and E-commerce",
  "Technology",
  "Other",
];

export const requestDemoCapabilities = [
  "Branded company stores",
  "Employee onboarding kits",
  "On-demand and bulk swag",
  "Rewards and milestone gifting",
  "Department budgets and approvals",
  "Prospect and client gifting",
  "Pan-India production and fulfilment",
];

export const requestDemoRequirements = [
  "Company Swag Store",
  "Employee Onboarding Kits",
  "Rewards and Recognition",
  "Bulk Swag Orders",
  "Prospect and Client Gifting",
  "Multiple Requirements",
];

export const requestDemoNextSteps = [
  "Our team reviews your request",
  "A Shelf Merch specialist contacts you",
  "We understand your swag requirements",
  "We schedule a personalised platform demo",
];

const REQUEST_DEMO_WHATSAPP_PHONE = "917337221188";

export function getRequestDemoFirstName(fullName: string) {
  return fullName.trim().split(/\s+/)[0] || "there";
}

export function buildRequestDemoWhatsAppMessage(values?: Partial<DemoLeadFormValues>) {
  const lines = ["Hi Shelf Merch, I would like to discuss a corporate merch requirement."];
  const details = [
    values?.fullName ? `Full name: ${values.fullName}` : "",
    values?.companyName ? `Company: ${values.companyName}` : "",
    values?.companySize ? `Company size: ${values.companySize}` : "",
    values?.industry ? `Industry: ${values.industry}` : "",
    values?.workEmail ? `Work email: ${values.workEmail}` : "",
    values?.mobileNumber ? `Mobile: ${values.mobileNumber}` : "",
    values?.requirement ? `Requirement: ${values.requirement}` : "",
  ].filter(Boolean);

  if (details.length) {
    lines.push("", "My details:", ...details);
  }

  return lines.join("\n");
}

export function buildRequestDemoWhatsAppHref(message = buildRequestDemoWhatsAppMessage()) {
  return `https://wa.me/${REQUEST_DEMO_WHATSAPP_PHONE}?text=${encodeURIComponent(message)}`;
}
