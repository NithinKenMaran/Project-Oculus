/* Oculus demo data. Everything here is fictional demo data. */
window.OC = window.OC || {};

OC.USERS = [
  { username: "priya.raman", password: "oculus",     name: "Dr. Priya Raman", role: "Pathologist · Haematology lab", initials: "PR" },
  { username: "judge",       password: "oculus2026", name: "Genesis Judge",   role: "Guest reviewer (read + confirm)", initials: "GJ" },
  { username: "demo",        password: "demo",       name: "Demo User",       role: "Lab technician", initials: "DU" },
];

OC.UNITS = [
  { id: "OC-02", name: "Haematology lab", kind: "live", note: "ESP32-CAM prototype unit" },
  { id: "OC-01", name: "Microbiology lab", kind: "sim",  note: "Simulated unit (tray of 4)" },
];

/* protocol = which analysis pipeline + which synthetic generator to use */
OC.PROTOCOLS = {
  malaria: { label: "Peripheral blood smear", detail: "Malaria parasite + differential · Giemsa", icon: "🩸", tint: "#fff1e8", lib: "malaria" },
  blood:   { label: "Peripheral blood smear", detail: "Differential count · Leishman", icon: "🩸", tint: "#fdecef", lib: "blood_normal" },
  afb:     { label: "Sputum for AFB", detail: "Ziehl–Neelsen stain", icon: "🫁", tint: "#eef4ff", lib: "afb" },
  fungi:   { label: "Fungal mount", detail: "KOH / LPCB mount", icon: "🍄", tint: "#eefaf2", lib: "fungi" },
};

OC.PATIENTS = [
  { code: "PT-20481", name: "Ravi Kumar",  age: 34, sex: "Male",   type: "Inpatient",  dept: "General Medicine", ward: "Ward 4B · Bed 12", doctor: "Dr. S. Anand",  note: "Fever for 4 days, chills" },
  { code: "PT-20502", name: "Selvam K.",   age: 61, sex: "Male",   type: "Outpatient", dept: "Pulmonology (DOTS)", ward: "OPD 3", doctor: "Dr. M. Iqbal", note: "Cough > 3 weeks, weight loss" },
  { code: "PT-20493", name: "Arjun J.",    age: 52, sex: "Male",   type: "Inpatient",  dept: "General Surgery", ward: "Ward 7 · Bed 3", doctor: "Dr. K. Rao", note: "Non-healing post-op wound, diabetic" },
  { code: "PT-20476", name: "Lakshmi M.",  age: 27, sex: "Female", type: "Inpatient",  dept: "Obstetrics", ward: "Labour ward · Bed 5", doctor: "Dr. A. Thomas", note: "Antenatal, routine CBC" },
  { code: "PT-20510", name: "Fathima B.",  age: 29, sex: "Female", type: "Outpatient", dept: "Dermatology", ward: "OPD 11", doctor: "Dr. N. Varghese", note: "Scaly annular lesion, forearm" },
];

/* expect: what the synthetic generator will plant (used by synth.js). status is the initial status. */
OC.TESTS = [
  { id: "T-0412", patient: "PT-20481", protocol: "malaria", slide: "S3", run: "Run 0412", unit: "OC-02", scanned: "14:21", status: "review", urgent: true,
    fields: 24, seed: 11, expect: { infectedFields: 9, species: "vivax" } },
  { id: "T-0413", patient: "PT-20481", protocol: "afb", slide: "—", run: "—", unit: "OC-01", scanned: null, status: "pending",
    pendingNote: "Sample not yet received" },
  { id: "T-0408", patient: "PT-20502", protocol: "afb", slide: "S1", run: "Run 0408", unit: "OC-01", scanned: "13:12", status: "review",
    fields: 24, seed: 23, expect: { grade: "2+" } },
  { id: "T-0409", patient: "PT-20493", protocol: "fungi", slide: "S2", run: "Run 0409", unit: "OC-01", scanned: "13:40", status: "review",
    fields: 12, seed: 37, expect: { species: "fumigatus" } },
  { id: "T-0411", patient: "PT-20476", protocol: "blood", slide: "S2", run: "Run 0411", unit: "OC-02", scanned: "13:58", status: "ready",
    fields: 12, seed: 41, expect: {} },
  { id: "T-0414", patient: "PT-20510", protocol: "fungi", slide: "—", run: "—", unit: "OC-01", scanned: null, status: "pending",
    pendingNote: "Queued in tray, position 3" },
];

OC.STATUS = {
  review:  { label: "Review",       pill: "red" },
  ready:   { label: "Ready to sign", pill: "green" },
  pending: { label: "Pending",      pill: "grey" },
  signed:  { label: "Signed",       pill: "blue" },
  rejected:{ label: "Re-scan requested", pill: "amber" },
};
