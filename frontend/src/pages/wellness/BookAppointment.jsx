import { useEffect, useLayoutEffect, useMemo, useState, useContext, useCallback, useRef } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Calendar, Clock, Stethoscope, Info, Sparkles } from "lucide-react";
import { fetchApi } from "../../utils/api";
import { useNotify } from "../../utils/notify";
import { loadRazorpaySdk } from "../../utils/razorpay";
import { AuthContext } from "../../App";
import PageHeader from "../../components/PageHeader";
import SearchableSelect from "../../components/ui/SearchableSelect";
import { usePermissions } from "../../hooks/usePermissions";
import { isWellnessStaffBookingIdentity } from "../../utils/wellnessBookingMode";

// Half-hour slots from 09:00 to 19:00 — used when the patient hasn't picked a
// preferred doctor. Once a doctor IS chosen we use that doctor's actual
// availability via /doctors/:id/time-slots. The static set keeps the
// "any-doctor, admin will assign" path usable without a doctor lookup.
const GENERIC_SLOTS = (() => {
  const out = [];
  for (let h = 9; h <= 19; h++) {
    out.push(`${String(h).padStart(2, "0")}:00`);
    if (h < 19) out.push(`${String(h).padStart(2, "0")}:30`);
  }
  return out;
})();

// Shared chrome for every control in the booking form. Previously each
// field hardcoded rgba(255,255,255,0.05)/0.1 — invisible in light mode,
// and it only looked right because the wellness theme overrides
// `input, select, textarea` with `!important`. Theme tokens instead, so
// the form renders correctly in light AND dark, wellness or not.
const FIELD_STYLE = {
  width: "100%",
  padding: "0.7rem",
  background: "var(--input-bg)",
  borderWidth: "1px",
  borderStyle: "solid",
  borderColor: "var(--border-color)",
  borderRadius: 8,
  color: "var(--text-primary)",
  fontSize: "0.9rem",
};

const BOOKING_PANEL_STYLE = {
  padding: "1.5rem",
  background: "var(--surface-color)",
  borderRadius: 12,
  borderWidth: "1px",
  borderStyle: "solid",
  borderColor: "var(--border-color)",
  boxShadow: "var(--shadow-sm)",
};

const INFO_CALLOUT_STYLE = {
  marginTop: "0.5rem",
  padding: "0.5rem 0.7rem",
  background: "var(--info-bg)",
  borderWidth: "1px",
  borderStyle: "solid",
  borderColor: "var(--info-border)",
  borderRadius: 6,
  fontSize: "0.78rem",
  color: "var(--text-secondary)",
  display: "flex",
  alignItems: "flex-start",
  gap: "0.4rem",
};

const EMPTY_STATE_STYLE = {
  textAlign: "center",
  padding: "2rem 1rem",
  color: "var(--text-secondary)",
  background: "var(--subtle-bg)",
  borderRadius: 8,
  borderWidth: "1px",
  borderStyle: "dashed",
  borderColor: "var(--border-color)",
};

const APPOINTMENT_CARD_STYLE = {
  padding: "1rem",
  background: "var(--subtle-bg)",
  borderRadius: 8,
  borderWidth: "1px",
  borderStyle: "solid",
  borderColor: "var(--border-color)",
  borderLeftWidth: "4px",
  borderLeftStyle: "solid",
  borderLeftColor: "var(--accent-color)",
  display: "flex",
  justifyContent: "space-between",
  alignItems: "start",
  gap: "1rem",
};

// Today's date as YYYY-MM-DD in the browser's local timezone (not UTC), so the
// min-date constraint and slot filtering are correct for IST and other UTC+
// timezones where midnight local ≠ midnight UTC.
function todayLocalDate() {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

// Remove time slots that are already in the past when `date` is today.
// Applies a 30-minute buffer so patients cannot book a slot that starts
// within the next half hour.
function filterPastSlots(slots, date) {
  if (date !== todayLocalDate()) return slots;
  const now = new Date();
  const cutoff = now.getTime() + 30 * 60 * 1000;
  return slots.filter((slot) => {
    const [h, m] = slot.split(":").map(Number);
    const slotTime = new Date();
    slotTime.setHours(h, m, 0, 0);
    return slotTime.getTime() > cutoff;
  });
}

export default function BookAppointment() {
  const notify = useNotify();
  const navigate = useNavigate();
  const { user } = useContext(AuthContext);
  const {
    hasPermission,
    isOwner,
    userType: permissionUserType,
    roles,
  } = usePermissions();
  const currentUserType = String(permissionUserType || user?.userType || "").toUpperCase();
  const userRole = String(user?.role || "").toUpperCase();
  const isCustomerSession = currentUserType === "CUSTOMER" || userRole === "CUSTOMER";
  const [searchParams] = useSearchParams();
  const requestedBookingMode = String(searchParams.get("mode") || "").toLowerCase();
  const isStaffIdentity = isWellnessStaffBookingIdentity({
    user,
    roles,
    isOwner,
    permissionUserType,
  });
  const canStaffBookForPatient = !isCustomerSession && isStaffIdentity && (
    isOwner
    || currentUserType === "OWNER"
    || userRole === "ADMIN"
    || userRole === "MANAGER"
    || hasPermission("book_appointment", "write")
  );
  // The shared route has two explicit UX modes. A USER/customer account stays
  // in self-booking even if it has a broad appointment permission; custom
  // staff roles keep patient booking when entering through the staff link.
  const isStaffBooking = requestedBookingMode === "self"
    ? false
    : canStaffBookForPatient && (requestedBookingMode !== "staff" || isStaffIdentity);
  // #service-catalog "Book service" deep-link: ?serviceId=<id> pre-selects the
  // service the user tapped in the catalog. They fill in the rest (date/time/
  // doctor) as usual.
  const [doctors, setDoctors] = useState([]);
  const [services, setServices] = useState([]);
  const [memberships, setMemberships] = useState([]);
  const [treatmentPlans, setTreatmentPlans] = useState([]);
  const [myAppointments, setMyAppointments] = useState([]);
  const [patientAppointments, setPatientAppointments] = useState([]);
  const [selectedPatient, setSelectedPatient] = useState(null);
  const [patientSearch, setPatientSearch] = useState("");
  const [patientResults, setPatientResults] = useState([]);
  const [patientSearchLoading, setPatientSearchLoading] = useState(false);
  const [patientContextLoading, setPatientContextLoading] = useState(false);
  const [showAddPatient, setShowAddPatient] = useState(false);
  const [newPatient, setNewPatient] = useState({ name: "", phone: "", email: "" });
  const [creatingPatient, setCreatingPatient] = useState(false);
  const [availableSlots, setAvailableSlots] = useState(() =>
    filterPastSlots(GENERIC_SLOTS, todayLocalDate()),
  );
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [slotsLoading, setSlotsLoading] = useState(false);
  const [doctorsLoading, setDoctorsLoading] = useState(false);
  const doctorFetchId = useRef(0);
  const slotFetchId = useRef(0);
  const patientContextFetchId = useRef(0);
  const pageRef = useRef(null);

  // Payment choice — 'later' (default, no payment now) or 'now' (Razorpay
  // before slot reservation). Reuses the existing payments infrastructure
  // via /api/wellness/appointments/book-and-pay + /confirm-payment.
  const [paymentChoice, setPaymentChoice] = useState("later");

  // Payment block disabled per product decision; backend + handler stay
  // wired so flipping this to `true` restores the UI with no other changes.
  // Named constant (not literal `false`) so ESLint's
  // no-constant-binary-expression rule doesn't fire on `{… && (...)}`.
  const SHOW_PAYMENT_BLOCK = false;

  // Read URL params synchronously for initial form values. Used by the
  // service-catalog and calendar-to-booking handoffs:
  //   ?serviceId=<id>  — pre-selects the service dropdown. Set in initial
  //                       state so the <select> auto-selects the matching
  //                       option the moment services finish loading.
  //   ?doctorId=<id>   — pre-selects the doctor chosen on the calendar.
  //   ?date=YYYY-MM-DD — pre-selects the appointment date
  //   ?time=HH:mm      — pre-selects the time slot
  // `reason` is intentionally NOT taken from the URL — notes can be long /
  // medical and shouldn't leak via browser history or referrer headers. The
  // user types it on this page directly.
  const urlServiceId = searchParams.get("serviceId") || "";
  const urlDoctorId = searchParams.get("doctorId") || "";
  const urlDate = searchParams.get("date");
  const urlTime = searchParams.get("time");
  const initialDoctorId = /^\d+$/.test(urlDoctorId) && Number.isSafeInteger(Number(urlDoctorId))
    ? urlDoctorId
    : "";
  const contactId = searchParams.get("contactId");
  const patientId = searchParams.get("patientId");
  const returnTo = searchParams.get("returnTo");
  const contactReturn = contactId && returnTo && returnTo.startsWith("/contacts/");
  const initialDate =
    urlDate && /^\d{4}-\d{2}-\d{2}$/.test(urlDate) ? urlDate : todayLocalDate();
  const initialTime = urlTime && /^\d{2}:\d{2}$/.test(urlTime) ? urlTime : "";

  // Diagnostic: surface what the handoff URL is delivering. Inlined so the
  // browser console shows the values without needing to expand an object.
  // Remove once the marketing-site → CRM flow is stable in production.
  if (typeof window !== "undefined") {
    console.warn(
      `[BookAppointment handoff] doctorId="${initialDoctorId}" serviceId="${urlServiceId}" date="${urlDate}" time="${urlTime}" — full search: ${window.location.search}`,
    );
  }

  const [formData, setFormData] = useState({
    phone: "",
    reason: "",
    doctorId: initialDoctorId,
    serviceId: urlServiceId,
    membershipId: "",
    appointmentDate: initialDate,
    appointmentTime: initialTime,
    treatmentPlanId: "",
  });
  const showIndiaPrefix = !formData.phone.trimStart().startsWith("+") &&
    formData.phone.replace(/\D/g, "").length <= 10;

  const loadStaffPatientContext = useCallback(async (patient) => {
    if (!patient?.id) return;
    const requestId = ++patientContextFetchId.current;
    setPatientContextLoading(true);
    try {
      const context = await fetchApi(
        `/api/wellness/appointments/booking-patients/${patient.id}/context`,
      );
      if (requestId !== patientContextFetchId.current) return;
      setSelectedPatient(context.patient || patient);
      setMemberships(Array.isArray(context.memberships) ? context.memberships : []);
      setTreatmentPlans(Array.isArray(context.packages) ? context.packages : []);
      setPatientAppointments(Array.isArray(context.appointments) ? context.appointments : []);
      setFormData((current) => ({ ...current, membershipId: "", treatmentPlanId: "" }));
    } catch (err) {
      if (requestId === patientContextFetchId.current) {
        setMemberships([]);
        setTreatmentPlans([]);
        setPatientAppointments([]);
        notify.error(err.message || "Failed to load patient booking details");
      }
    } finally {
      if (requestId === patientContextFetchId.current) setPatientContextLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    loadData();
  }, [isStaffBooking]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!isStaffBooking || !canStaffBookForPatient || !patientId || selectedPatient) return;
    const parsedId = Number(patientId);
    if (Number.isInteger(parsedId) && parsedId > 0) {
      loadStaffPatientContext({ id: parsedId });
    }
  }, [isStaffBooking, canStaffBookForPatient, patientId, selectedPatient, loadStaffPatientContext]);

  useEffect(() => {
    const query = patientSearch.trim();
    if (!isStaffBooking || !canStaffBookForPatient || selectedPatient || query.length < 2) {
      setPatientResults([]);
      setPatientSearchLoading(false);
      return undefined;
    }
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setPatientSearchLoading(true);
      try {
        const result = await fetchApi(
          `/api/wellness/appointments/booking-patients?q=${encodeURIComponent(query)}`,
        );
        if (!cancelled) setPatientResults(Array.isArray(result?.patients) ? result.patients : []);
      } catch (err) {
        if (!cancelled) {
          setPatientResults([]);
          notify.error(err.message || "Failed to search patients");
        }
      } finally {
        if (!cancelled) setPatientSearchLoading(false);
      }
    }, 250);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [patientSearch, selectedPatient, isStaffBooking, canStaffBookForPatient, notify]);

  // The shared <main> can retain a scroll position from a taller page. In
  // Chrome that position can keep its scrollHeight larger than this page's
  // actual content, leaving an empty area below the booking cards. Bound only
  // this route's main scroll to the rendered page bottom; the appointments
  // list keeps its own 60vh scroll container.
  useLayoutEffect(() => {
    if (loading) return undefined;
    const page = pageRef.current;
    const main = page?.closest("main");
    if (!main) return undefined;

    const clampMainScroll = () => {
      const contentBottom = page.getBoundingClientRect().bottom
        - main.getBoundingClientRect().top + main.scrollTop;
      const maxScroll = Math.max(0, Math.ceil(contentBottom - main.clientHeight));
      if (main.scrollTop > maxScroll) main.scrollTop = maxScroll;
    };

    clampMainScroll();
    main.addEventListener("scroll", clampMainScroll);
    window.addEventListener("resize", clampMainScroll);
    return () => {
      main.removeEventListener("scroll", clampMainScroll);
      window.removeEventListener("resize", clampMainScroll);
    };
  }, [loading, myAppointments.length, patientAppointments.length]);

  const refreshDoctors = useCallback(async (date, serviceId) => {
    const requestId = ++doctorFetchId.current;
    setDoctorsLoading(true);
    try {
      const params = new URLSearchParams({ date, withSlots: "true" });
      if (serviceId) params.set("serviceId", serviceId);
      const data = await fetchApi(`/api/wellness/doctors/availability?${params.toString()}`);
      if (requestId === doctorFetchId.current) {
        setDoctors(Array.isArray(data) ? data : []);
      }
    } catch (_err) {
      if (requestId === doctorFetchId.current) {
        setDoctors([]);
        notify.error("Failed to load doctors for this date");
      }
    } finally {
      if (requestId === doctorFetchId.current) setDoctorsLoading(false);
    }
  }, [notify]);

  useEffect(() => {
    refreshDoctors(formData.appointmentDate, formData.serviceId);
  }, [formData.appointmentDate, formData.serviceId, refreshDoctors]);

  // Invalidate in-flight availability requests when this page unmounts. The
  // request ids also ensure a response for an older doctor/date/service can
  // never replace slots for the patient's current selection.
  useEffect(() => () => {
    doctorFetchId.current += 1;
    slotFetchId.current += 1;
    patientContextFetchId.current += 1;
  }, []);

  // Diagnostic: log when services arrive so we can confirm whether the URL
  // serviceId is actually in this tenant's catalog.
  useEffect(() => {
    if (!urlServiceId || services.length === 0) return;
    const match = services.find((s) => String(s.id) === String(urlServiceId));
    console.warn(
      "[BookAppointment handoff] services loaded:",
      services.length,
      "— urlServiceId",
      urlServiceId,
      "→",
      match ? `MATCH (${match.name})` : "NOT FOUND",
    );
  }, [services, urlServiceId]);

  const loadData = async () => {
    try {
      setLoading(true);
      const [servicesData, appointmentsData, membershipsData, packagesData] =
        await Promise.all([
          fetchApi("/api/wellness/services").catch(() => []),
          isStaffBooking ? Promise.resolve([]) : fetchApi("/api/wellness/appointments/my").catch(() => []),
          isStaffBooking ? Promise.resolve([]) : fetchApi("/api/wellness/appointments/my-memberships").catch(() => []),
          isStaffBooking ? Promise.resolve([]) : fetchApi("/api/wellness/appointments/my-packages").catch(() => []),
        ]);

      setServices(
        Array.isArray(servicesData)
          ? servicesData.filter((s) => s.isActive !== false)
          : [],
      );
      setMyAppointments(
        Array.isArray(appointmentsData) ? appointmentsData : [],
      );
      if (!isStaffBooking) {
        setMemberships(Array.isArray(membershipsData) ? membershipsData : []);
        setTreatmentPlans(Array.isArray(packagesData) ? packagesData : []);
      } else {
        setMemberships([]);
        setTreatmentPlans([]);
      }
    } catch (err) {
      console.error("Failed to load data:", err);
      notify.error("Failed to load appointment data");
    } finally {
      setLoading(false);
    }
  };

  const chooseStaffPatient = (patient) => {
    setPatientSearch("");
    setPatientResults([]);
    setSelectedPatient(patient);
    setMemberships([]);
    setTreatmentPlans([]);
    setPatientAppointments([]);
    setFormData((current) => ({ ...current, membershipId: "", treatmentPlanId: "" }));
    loadStaffPatientContext(patient);
  };

  const clearStaffPatient = () => {
    patientContextFetchId.current += 1;
    setSelectedPatient(null);
    setPatientSearch("");
    setPatientResults([]);
    setMemberships([]);
    setTreatmentPlans([]);
    setPatientAppointments([]);
    setPatientContextLoading(false);
    setFormData((current) => ({ ...current, membershipId: "", treatmentPlanId: "" }));
  };

  const handleCreateWalkInPatient = async () => {
    if (!newPatient.name.trim() || creatingPatient) return;
    setCreatingPatient(true);
    try {
      const patient = await fetchApi("/api/wellness/appointments/booking-patients", {
        method: "POST",
        body: JSON.stringify({
          name: newPatient.name.trim(),
          phone: newPatient.phone.trim() || undefined,
          email: newPatient.email.trim() || undefined,
          source: "walk-in",
        }),
      });
      setShowAddPatient(false);
      setNewPatient({ name: "", phone: "", email: "" });
      notify.success("Patient added");
      chooseStaffPatient(patient);
    } catch (err) {
      notify.error(err.message || "Failed to add patient");
    } finally {
      setCreatingPatient(false);
    }
  };

  const handleDateChange = async (date) => {
    // Real-time today validation
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const selectedDate = new Date(date);
    selectedDate.setHours(0, 0, 0, 0);

    // Prevent selecting a past date
    if (selectedDate < today) {
      notify.error("Please select a future date and time for your appointment");
      return;
    }
    setFormData({ ...formData, appointmentDate: date, appointmentTime: "" });
    // Reload slots if doctor is already selected; otherwise fall back to the
    // generic preset (admin assigns the doctor at triage time).
    if (formData.doctorId) {
      loadTimeSlots(formData.doctorId, date, formData.serviceId);
    } else {
      slotFetchId.current += 1;
      setSlotsLoading(false);
      setAvailableSlots(filterPastSlots(GENERIC_SLOTS, date));
    }
  };

  const loadTimeSlots = async (doctorId, date, serviceId = formData.serviceId, preserveSlot = "") => {
    const requestId = ++slotFetchId.current;
    try {
      setSlotsLoading(true);
      const params = new URLSearchParams({ date });
      if (serviceId) params.set("serviceId", serviceId);
      const slotsData = await fetchApi(`/api/wellness/doctors/${doctorId}/time-slots?${params.toString()}`);
      if (requestId !== slotFetchId.current) return;
      if (slotsData.available && Array.isArray(slotsData.slots)) {
        const slots = filterPastSlots(slotsData.slots, date);
        if (preserveSlot && !slots.includes(preserveSlot)) {
          slots.push(preserveSlot);
          slots.sort();
        }
        setAvailableSlots(slots);
      } else {
        setAvailableSlots([]);
        if (!slotsData.available) {
          notify.error(slotsData.reason || "No slots available");
        }
      }
    } catch (err) {
      if (requestId !== slotFetchId.current) return;
      console.error("Failed to load time slots:", err);
      setAvailableSlots([]);
      notify.error("Failed to load available time slots");
    } finally {
      if (requestId === slotFetchId.current) setSlotsLoading(false);
    }
  };

  // Calendar booking handoffs arrive with the doctor/date/time already chosen.
  // Load that doctor's real slot list while keeping the requested time selected.
  useEffect(() => {
    if (!initialDoctorId) return;
    loadTimeSlots(initialDoctorId, initialDate, urlServiceId, initialTime);
    // These values describe the one-time URL handoff for this page mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleDoctorChange = async (doctorId) => {
    setFormData({ ...formData, doctorId, appointmentTime: "" });
    if (doctorId) {
      await loadTimeSlots(doctorId, formData.appointmentDate, formData.serviceId);
    } else {
      // Patient cleared the doctor → revert to generic slots so they can still
      // pick a preferred time. Admin will reconcile against an actual doctor.
      slotFetchId.current += 1;
      setSlotsLoading(false);
      setAvailableSlots(
        filterPastSlots(GENERIC_SLOTS, formData.appointmentDate),
      );
    }
  };

  // ── Combobox options ────────────────────────────────────────────────
  // Both catalogues grow with the tenant (this clinic ships ~300 services
  // and ~20 practitioners), so the dropdowns are searchable comboboxes
  // rather than native <select>s. The empty-value row stays first so customers
  // can request no preference and staff can leave a booking unassigned.
  //
  // `keywords` carries text that is searchable but not shown in the label:
  // the doctor's specialty and their raw (un-prefixed) name, so typing
  // "derma" or "arjun" both land on Dr. ARJUN KUMAR.
  const doctorOptions = useMemo(
    () => [
      {
        value: "",
        label: isStaffBooking ? "— Leave unassigned —" : "— No preference (admin will assign) —",
      },
      ...doctors.map((doc) => {
        const name = (doc.name || "").trim();
        const isDoctor = (doc.wellnessRole || "").toLowerCase() === "doctor";
        const displayName = /^(dr\.?|doctor)\s/i.test(name)
          ? name
          : isDoctor
            ? `Dr. ${name}`
            : name;
        return {
          value: String(doc.id),
          label: doc.specialty
            ? `${displayName} — ${doc.specialty}`
            : displayName,
          hint: doc.available ? "" : `(${doc.unavailableReason || "Unavailable"})`,
          keywords: `${name} ${doc.specialty || ""}`,
          disabled: !doc.available,
        };
      }),
    ],
    [doctors, isStaffBooking],
  );

  const serviceOptions = useMemo(
    () => [
      { value: "", label: "— Select a Service —" },
      ...services.map((svc) => ({
        value: String(svc.id),
        label: svc.name,
        hint: svc.basePrice ? `(₹${svc.basePrice})` : "",
        keywords: svc.category || "",
      })),
    ],
    [services],
  );

  // Look up the currently-selected service (used for price display and to
  // decide whether the "Pay now" option is enabled).
  const selectedService = formData.serviceId
    ? services.find((s) => String(s.id) === String(formData.serviceId))
    : null;
  const serviceBase =
    selectedService && Number(selectedService.basePrice) > 0
      ? Number(selectedService.basePrice)
      : null;
  const paymentBreakdown = serviceBase
    ? (() => {
      const tax = Math.round(serviceBase * 0.18 * 100) / 100;
      const total = Math.round((serviceBase + tax + 49) * 100) / 100;
      return { base: serviceBase, tax, fee: 49, total };
    })()
    : null;

  const resetFormAfterSuccess = () => {
    setFormData({
      phone: "",
      reason: "",
      doctorId: "",
      serviceId: "",
      membershipId: "",
      treatmentPlanId: "",
      appointmentDate: todayLocalDate(),
      appointmentTime: "",
    });
    setAvailableSlots(filterPastSlots(GENERIC_SLOTS, todayLocalDate()));
    setPaymentChoice("later");
    if (isStaffBooking && selectedPatient) loadStaffPatientContext(selectedPatient);
    else loadData();
  };

  const finishBooking = () => {
    if (contactReturn) {
      navigate(returnTo, { replace: true });
      return;
    }
    resetFormAfterSuccess();
  };

  const handleBookAppointment = async (e) => {
    e.preventDefault();
    if (isStaffBooking && !selectedPatient) {
      notify.error("Select a patient before booking");
      return;
    }
    const phone = formData.phone.trim().replace(/[()\s-]/g, "");
    if (!isStaffBooking && !/^\+?\d{10,15}$/.test(phone)) {
      notify.error("Enter a valid phone number with 10 to 15 digits.");
      return;
    }
    if (!formData.reason.trim()) {
      notify.error("Please describe the reason for your appointment");
      return;
    }
    if (!formData.appointmentTime) {
      notify.error("Please pick a time");
      return;
    }
    const selectedDateTime = new Date(
      `${formData.appointmentDate}T${formData.appointmentTime}`,
    );
    if (isNaN(selectedDateTime.getTime()) || selectedDateTime <= new Date()) {
      notify.error("Please select a future date and time for your appointment");
      return;
    }
    if (paymentChoice === "now" && !paymentBreakdown) {
      notify.error(
        'Pay now requires a service with a fixed price. Pick "Pay after service" instead.',
      );
      return;
    }

    setSubmitting(true);

    // ───── Pay now flow ─────
    if (paymentChoice === "now") {
      let orderEnvelope;
      try {
        orderEnvelope = await fetchApi(
          "/api/wellness/appointments/book-and-pay",
          {
            method: "POST",
            body: JSON.stringify({
              ...(!isStaffBooking && { phone }),
              reason: formData.reason.trim(),
              doctorId: formData.doctorId ? parseInt(formData.doctorId) : null,
              serviceId: parseInt(formData.serviceId),
              membershipId: formData.membershipId
                ? parseInt(formData.membershipId)
                : null,
              ...(isStaffBooking && selectedPatient
                ? { patientId: Number(selectedPatient.id) }
                : {}),
              appointmentDate: formData.appointmentDate,
              appointmentTime: formData.appointmentTime,
              bookingType: "CLINIC_VISIT",
            }),
          },
        );
      } catch (err) {
        notify.error(err.message || "Could not start payment");
        setSubmitting(false);
        return;
      }

      try {
        await loadRazorpaySdk();
      } catch (err) {
        notify.error(err.message || "Could not load Razorpay");
        setSubmitting(false);
        return;
      }

      const rzp = new window.Razorpay({
        key: orderEnvelope.key,
        amount: orderEnvelope.amount,
        currency: orderEnvelope.currency,
        name: "Dr. Haror's Wellness",
        description: orderEnvelope.service?.name || "Appointment",
        order_id: orderEnvelope.orderId,
        theme: { color: "#a07c4a" },
        modal: { ondismiss: () => setSubmitting(false) },
        handler: async (resp) => {
          try {
            const confirmRes = await fetchApi(
              "/api/wellness/appointments/confirm-payment",
              {
                method: "POST",
                body: JSON.stringify({
                  paymentId: orderEnvelope.paymentId,
                  razorpay_order_id: resp.razorpay_order_id,
                  razorpay_payment_id: resp.razorpay_payment_id,
                  razorpay_signature: resp.razorpay_signature,
                }),
              },
            );
            if (confirmRes.success) {
              notify.success(
                `Payment received. Appointment confirmed (#${confirmRes.visitId}).`,
              );
              finishBooking();
            } else {
              notify.error(
                "Payment captured but confirmation failed — our team will reach out.",
              );
            }
          } catch (err) {
            notify.error(
              err.message ||
              "Payment captured but confirmation failed. Keep the payment id: " +
              resp.razorpay_payment_id,
            );
          } finally {
            setSubmitting(false);
          }
        },
      });
      rzp.on("payment.failed", (resp) => {
        const err = (resp && resp.error) || {};
        notify.error(
          err.description || "Payment failed. Try a different card or method.",
        );
        setSubmitting(false);
      });
      rzp.open();
      return;
    }

    // ───── Pay-after-service flow (existing) ─────
    try {
      const result = await fetchApi(
        isStaffBooking
          ? "/api/wellness/appointments/book-for-patient"
          : "/api/wellness/appointments/book",
        {
        method: "POST",
        body: JSON.stringify({
          ...(!isStaffBooking && { phone }),
          reason: formData.reason.trim(),
          doctorId: formData.doctorId ? parseInt(formData.doctorId) : null,
          serviceId: formData.serviceId ? parseInt(formData.serviceId) : null,
          membershipId: formData.membershipId
            ? parseInt(formData.membershipId)
            : null,
          ...(isStaffBooking && selectedPatient
            ? { patientId: Number(selectedPatient.id) }
            : {}),
          ...(formData.treatmentPlanId
            ? { treatmentPlanId: Number(formData.treatmentPlanId) }
            : {}),
          appointmentDate: formData.appointmentDate,
          appointmentTime: formData.appointmentTime,
        }),
        },
      );

      if (result.success) {
        const apt = result.appointment;
        notify.success(
          apt.doctorAssigned
            ? `Appointment booked with Dr. ${apt.doctorName}`
            : "Appointment requested — our team will assign a doctor and confirm shortly.",
        );
        finishBooking();
      }
    } catch (err) {
      notify.error(err.message || "Failed to book appointment");
    } finally {
      setSubmitting(false);
    }
  };

  const handleCancelAppointment = async (appointmentId) => {
    if (
      !(await notify.confirm({
        title: "Cancel Appointment",
        message: "Are you sure you want to cancel this appointment?",
        confirmText: "Cancel",
        destructive: true,
      }))
    )
      return;

    try {
      await fetchApi(`/api/wellness/appointments/${appointmentId}/cancel`, {
        method: "POST",
      });
      notify.success("Appointment cancelled");
      loadData();
    } catch (err) {
      notify.error(err.message || "Failed to cancel appointment");
    }
  };

  const appointmentsToShow = isStaffBooking ? patientAppointments : myAppointments;

  if (loading) {
    return (
      <div style={{ padding: "2rem", textAlign: "center" }}>
        <div style={{ color: "var(--text-secondary)" }}>Loading...</div>
      </div>
    );
  }

  return (
    <div ref={pageRef} className="wellness-book-appointment-page" style={{ padding: "2rem", animation: "fadeIn 0.5s ease-out" }}>
      <PageHeader
        icon={Calendar}
        title="Book an Appointment"
        description={isStaffBooking
          ? "Schedule an appointment for an existing or walk-in patient"
          : "Schedule a consultation with our healthcare professionals"}
      />

      <div
        className="wellness-book-appointment-layout"
        style={{
          display: "grid",
          gridTemplateColumns: "1fr 1fr",
          gap: "2rem",
          maxWidth: "1200px",
        }}
      >
        {/* Booking Form */}
        <div
          data-testid="book-appointment-form-card"
          style={{
            ...BOOKING_PANEL_STYLE,
          }}
        >
          <h2
            style={{
              fontSize: "1.2rem",
              fontWeight: 600,
              marginBottom: "1.5rem",
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
            }}
          >
            <Stethoscope size={20} /> New Appointment
          </h2>

          <form
            onSubmit={handleBookAppointment}
            style={{ display: "flex", flexDirection: "column", gap: "1.25rem" }}
          >
            {isStaffBooking && (
              <div>
                <label
                  htmlFor="staff-booking-patient-search"
                  style={{
                    fontSize: "0.85rem",
                    fontWeight: 500,
                    color: "var(--text-primary)",
                    display: "block",
                    marginBottom: "0.5rem",
                  }}
                >
                  Patient *
                </label>
                {selectedPatient ? (
                  <div
                    data-testid="booking-selected-patient"
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "0.75rem",
                      padding: "0.7rem",
                      border: "1px solid var(--border-color)",
                      borderRadius: 8,
                      background: "var(--subtle-bg)",
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600 }}>{selectedPatient.name}</div>
                      <div style={{ color: "var(--text-secondary)", fontSize: "0.8rem" }}>
                        {[selectedPatient.phone, selectedPatient.email].filter(Boolean).join(" · ") || "No contact details"}
                      </div>
                    </div>
                    <button type="button" onClick={clearStaffPatient} style={{ ...FIELD_STYLE, width: "auto", cursor: "pointer" }}>
                      Change
                    </button>
                  </div>
                ) : (
                  <>
                    <input
                      id="staff-booking-patient-search"
                      type="search"
                      role="combobox"
                      aria-label="Search patients"
                      aria-autocomplete="list"
                      aria-expanded={patientResults.length > 0}
                      aria-controls="staff-booking-patient-results"
                      value={patientSearch}
                      onChange={(event) => setPatientSearch(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") event.preventDefault();
                      }}
                      placeholder="Search by patient name, phone, or email"
                      style={FIELD_STYLE}
                    />
                    {patientSearchLoading && (
                      <div role="status" style={{ marginTop: "0.4rem", fontSize: "0.8rem", color: "var(--text-secondary)" }}>
                        Searching patients…
                      </div>
                    )}
                    {patientResults.length > 0 && (
                      <div
                        id="staff-booking-patient-results"
                        role="listbox"
                        aria-label="Patient search results"
                        style={{
                          marginTop: "0.35rem",
                          border: "1px solid var(--border-color)",
                          borderRadius: 8,
                          overflow: "hidden",
                        }}
                      >
                        {patientResults.map((patient) => (
                          <button
                            key={patient.id}
                            type="button"
                            role="option"
                            aria-selected="false"
                            onClick={() => chooseStaffPatient(patient)}
                            style={{
                              width: "100%",
                              display: "block",
                              textAlign: "left",
                              padding: "0.65rem 0.75rem",
                              border: 0,
                              borderBottom: "1px solid var(--border-color)",
                              background: "var(--surface-color)",
                              color: "var(--text-primary)",
                              cursor: "pointer",
                            }}
                          >
                            <span style={{ display: "block", fontWeight: 600 }}>{patient.name}</span>
                            <span style={{ display: "block", fontSize: "0.8rem", color: "var(--text-secondary)" }}>
                              {[patient.phone, patient.email].filter(Boolean).join(" · ") || "No contact details"}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                    {patientSearch.trim().length >= 2 && !patientSearchLoading && patientResults.length === 0 && (
                      <div style={{ marginTop: "0.4rem", fontSize: "0.8rem", color: "var(--text-secondary)" }}>
                        No matching patient found. Add them as a walk-in patient below.
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => setShowAddPatient(true)}
                      style={{
                        marginTop: "0.6rem",
                        padding: "0.5rem 0.75rem",
                        border: "1px solid var(--border-color)",
                        borderRadius: 8,
                        background: "transparent",
                        color: "var(--text-primary)",
                        cursor: "pointer",
                      }}
                    >
                      Add walk-in patient
                    </button>
                  </>
                )}
                {patientContextLoading && (
                  <div role="status" style={{ marginTop: "0.4rem", fontSize: "0.8rem", color: "var(--text-secondary)" }}>
                    Loading patient memberships and packages…
                  </div>
                )}
              </div>
            )}

            {!isStaffBooking && (
              <div>
                <label htmlFor="booking-phone" style={{
                  fontSize: "0.85rem",
                  fontWeight: 500,
                  color: "var(--text-primary)",
                  display: "block",
                  marginBottom: "0.5rem",
                }}>
                  Phone number *
                </label>
                <div style={{ position: "relative" }}>
                  {showIndiaPrefix && <span aria-hidden="true" style={{
                    position: "absolute", insetInlineStart: "0.7rem", top: "50%",
                    transform: "translateY(-50%)", color: "var(--text-secondary)",
                    fontSize: "0.9rem", pointerEvents: "none",
                  }}>+91</span>}
                  <input id="booking-phone" type="tel" autoComplete="tel" required
                    placeholder="Enter your phone number" maxLength={32} data-default-prefix={showIndiaPrefix}
                    value={formData.phone}
                    onChange={e => setFormData({ ...formData, phone: e.target.value })}
                    aria-describedby="booking-phone-hint" style={FIELD_STYLE} />
                </div>
                <small id="booking-phone-hint">Indian numbers use +91 by default. For international numbers, include the country code.</small>
              </div>
            )}

            {/* Reason — required. Triage-critical when doctor is left blank. */}
            <div>
              <label
                style={{
                  fontSize: "0.85rem",
                  fontWeight: 500,
                  color: "var(--text-primary)",
                  display: "block",
                  marginBottom: "0.5rem",
                }}
              >
                Reason for Appointment *
              </label>
              <textarea
                value={formData.reason}
                onChange={(e) =>
                  setFormData({ ...formData, reason: e.target.value })
                }
                placeholder="Briefly describe the issue or reason for your visit"
                rows={3}
                maxLength={1000}
                required
                style={{
                  ...FIELD_STYLE,
                  resize: "vertical",
                  fontFamily: "inherit",
                  boxSizing: "border-box",
                }}
              />
            </div>

            {/* Customers may state a doctor preference; staff can assign one
                directly or leave the booking open for later assignment. */}
            <div>
              <label
                style={{
                  fontSize: "0.85rem",
                  fontWeight: 500,
                  color: "var(--text-primary)",
                  display: "block",
                  marginBottom: "0.5rem",
                }}
              >
                {isStaffBooking ? "Assign Doctor (Optional)" : "Preferred Doctor (Optional)"}
              </label>
              <SearchableSelect
                value={formData.doctorId}
                onChange={handleDoctorChange}
                onOpen={() => refreshDoctors(formData.appointmentDate, formData.serviceId)}
                options={doctorOptions}
                placeholder={isStaffBooking ? "Search doctors to assign" : "Search doctors, or leave blank for no preference"}
                emptyLabel={doctorsLoading ? "Loading doctors…" : "No doctor matches that search"}
                ariaLabel={isStaffBooking ? "Assign doctor" : "Preferred doctor"}
                minPopoverHeight={0}
              />
              {!doctorsLoading && doctors.length > 0 && doctors.every((doctor) => !doctor.available) && (
                <div style={INFO_CALLOUT_STYLE}>No doctors have available slots on this date. Choose another date or leave the doctor unselected.</div>
              )}
              {!formData.doctorId && isStaffBooking && (
                <div style={INFO_CALLOUT_STYLE}>
                  <Info size={13} style={{ marginTop: 2, flexShrink: 0 }} />
                  <span>Select a doctor to assign this appointment now, or leave it unassigned for later.</span>
                </div>
              )}
              {!formData.doctorId && !isStaffBooking && (
                <div style={INFO_CALLOUT_STYLE}>
                  <Info size={13} style={{ marginTop: 2, flexShrink: 0 }} />
                  <span>
                    Our team will assign a doctor based on the reason you
                    described and specialist availability.
                  </span>
                </div>
              )}
            </div>

            {/* Service Selection */}
            <div>
              <label
                style={{
                  fontSize: "0.85rem",
                  fontWeight: 500,
                  color: "var(--text-primary)",
                  display: "block",
                  marginBottom: "0.5rem",
                }}
              >
                Service (Optional)
              </label>
              <SearchableSelect
                value={formData.serviceId}
                onChange={(serviceId) => {
                  setFormData({ ...formData, serviceId, appointmentTime: "" });
                  if (formData.doctorId) loadTimeSlots(formData.doctorId, formData.appointmentDate, serviceId);
                }}
                options={serviceOptions}
                placeholder="Search services by name…"
                emptyLabel="No service matches that search"
                ariaLabel="Service"
                minPopoverHeight={0}
              />
            </div>

            {(isStaffBooking || treatmentPlans.length > 0) && (
              <div>
                <label
                  htmlFor="appointment-package"
                  style={{
                    fontSize: "0.85rem",
                    fontWeight: 500,
                    color: "var(--text-primary)",
                    display: "block",
                    marginBottom: "0.5rem",
                  }}
                >
                  Package (Optional)
                </label>
                <select
                  id="appointment-package"
                  aria-label="Package"
                  value={formData.treatmentPlanId}
                  onChange={(event) => {
                    const treatmentPlanId = event.target.value;
                    const plan = treatmentPlans.find((item) => String(item.id) === treatmentPlanId);
                    const serviceId = treatmentPlanId && plan?.serviceId
                      ? String(plan.serviceId)
                      : formData.serviceId;
                    setFormData({
                      ...formData,
                      treatmentPlanId,
                      serviceId,
                      membershipId: treatmentPlanId ? "" : formData.membershipId,
                      appointmentTime: serviceId !== formData.serviceId ? "" : formData.appointmentTime,
                    });
                    if (formData.doctorId && serviceId !== formData.serviceId) {
                      loadTimeSlots(formData.doctorId, formData.appointmentDate, serviceId);
                    }
                  }}
                  disabled={treatmentPlans.length === 0 || !!formData.membershipId}
                  style={{ ...FIELD_STYLE, opacity: treatmentPlans.length === 0 || formData.membershipId ? 0.6 : 1 }}
                >
                  <option value="">{treatmentPlans.length === 0 ? "— No available packages —" : "— None —"}</option>
                  {treatmentPlans.map((plan) => {
                    const remaining = Math.max(0, Number(plan.totalSessions) - Number(plan.completedSessions));
                    const name = plan.name || plan.servicePackage?.name || "Package";
                    return (
                      <option key={plan.id} value={plan.id}>
                        {name} · {remaining} session{remaining === 1 ? "" : "s"} left{plan.service?.name ? ` · ${plan.service.name}` : ""}
                      </option>
                    );
                  })}
                </select>
              </div>
            )}

            {/* Membership — optional. Loaded from /appointments/my-memberships, which
                returns only active+unexpired rows for the current patient. */}
            <div>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: "0.5rem",
                }}
              >
                <label
                  style={{
                    fontSize: "0.85rem",
                    fontWeight: 500,
                    color: "var(--text-primary)",
                  }}
                >
                  Membership (Optional)
                </label>
                {isStaffBooking && (
                  <Link
                    to="/wellness/memberships"
                    style={{
                      fontSize: "0.78rem",
                      color: "var(--primary-color, var(--accent-color, #6366f1))",
                      textDecoration: "none",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "0.25rem",
                    }}
                  >
                    <Sparkles size={12} /> Manage memberships
                  </Link>
                )}
              </div>
              <select
                aria-label="Membership"
                value={formData.membershipId}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    membershipId: e.target.value,
                    treatmentPlanId: e.target.value ? "" : formData.treatmentPlanId,
                  })
                }
                disabled={memberships.length === 0 || !!formData.treatmentPlanId}
                style={{
                  ...FIELD_STYLE,
                  opacity: memberships.length === 0 || formData.treatmentPlanId ? 0.6 : 1,
                  cursor: memberships.length === 0 || formData.treatmentPlanId ? "not-allowed" : "pointer",
                }}
              >
                <option value="">
                  {memberships.length === 0
                    ? "— No active memberships —"
                    : "— None —"}
                </option>
                {memberships.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.planName} (valid until{" "}
                    {new Date(m.endDate).toLocaleDateString()})
                  </option>
                ))}
              </select>
            </div>

            {/* Date & Time */}
            <div
              className="wellness-book-appointment-date-time"
              style={{
                display: "grid",
                gridTemplateColumns: "1fr 1fr",
                gap: "1rem",
              }}
            >
              <div>
                <label
                  style={{
                    fontSize: "0.85rem",
                    fontWeight: 500,
                    color: "var(--text-primary)",
                    display: "block",
                    marginBottom: "0.5rem",
                  }}
                >
                  Date *
                </label>
                <input
                  type="date"
                  value={formData.appointmentDate}
                  onChange={(e) => handleDateChange(e.target.value)}
                  min={todayLocalDate()}
                  style={FIELD_STYLE}
                />
              </div>
              <div>
                <label
                  style={{
                    fontSize: "0.85rem",
                    fontWeight: 500,
                    color: "var(--text-primary)",
                    display: "block",
                    marginBottom: "0.5rem",
                  }}
                >
                  Time *{" "}
                  {slotsLoading && (
                    <span style={{ fontSize: "0.75rem", opacity: 0.7 }}>
                      (Loading...)
                    </span>
                  )}
                </label>
                <SearchableSelect
                  value={formData.appointmentTime}
                  onChange={(appointmentTime) => setFormData({ ...formData, appointmentTime })}
                  disabled={availableSlots.length === 0}
                  options={availableSlots.map((slot) => ({ value: slot, label: slot }))}
                  placeholder={availableSlots.length === 0 ? "— No available slots —" : "— Select a time —"}
                  ariaLabel="Appointment time"
                  style={{ ...FIELD_STYLE, opacity: availableSlots.length === 0 ? 0.6 : 1 }}
                  minPopoverHeight={0}
                />
              </div>
            </div>

            {/* Payment Method — TEMPORARILY DISABLED per product decision.
                The pay-now radio + Razorpay handoff stay wired up in the
                handler + backend (/appointments/book-and-pay +
                /confirm-payment); flipping `SHOW_PAYMENT_BLOCK` (declared
                near the top of the component) to true restores the UI
                without any other changes. Default state
                `paymentChoice='later'` keeps the existing free-booking
                path active while this is off. */}
            {SHOW_PAYMENT_BLOCK && (
              <div
                style={{
                  padding: "1rem",
                  background: "var(--surface-color)",
                  borderRadius: 10,
                  border: "1px solid var(--border-color)",
                  display: "flex",
                  flexDirection: "column",
                  gap: "0.6rem",
                }}
              >
                <div
                  style={{
                    fontSize: "0.85rem",
                    fontWeight: 600,
                    color: "var(--text-primary)",
                  }}
                >
                  Payment
                </div>

                <label
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: "0.6rem",
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="radio"
                    name="paymentChoice"
                    value="later"
                    checked={paymentChoice === "later"}
                    onChange={() => setPaymentChoice("later")}
                    style={{ marginTop: "0.2rem" }}
                  />
                  <div>
                    <div
                      style={{ fontWeight: 500, color: "var(--text-primary)" }}
                    >
                      Pay after service
                    </div>
                    <div
                      style={{
                        fontSize: "0.78rem",
                        color: "var(--text-secondary)",
                      }}
                    >
                      Reserve the slot now and settle at the clinic.
                    </div>
                  </div>
                </label>

                <label
                  style={{
                    display: "flex",
                    alignItems: "flex-start",
                    gap: "0.6rem",
                    cursor: paymentBreakdown ? "pointer" : "not-allowed",
                    opacity: paymentBreakdown ? 1 : 0.55,
                  }}
                >
                  <input
                    type="radio"
                    name="paymentChoice"
                    value="now"
                    checked={paymentChoice === "now"}
                    disabled={!paymentBreakdown}
                    onChange={() => setPaymentChoice("now")}
                    style={{ marginTop: "0.2rem" }}
                  />
                  <div style={{ flex: 1 }}>
                    <div
                      style={{ fontWeight: 500, color: "var(--text-primary)" }}
                    >
                      Pay now{" "}
                      {paymentBreakdown
                        ? `· ₹${paymentBreakdown.total.toLocaleString("en-IN")}`
                        : ""}
                    </div>
                    <div
                      style={{
                        fontSize: "0.78rem",
                        color: "var(--text-secondary)",
                      }}
                    >
                      {paymentBreakdown
                        ? "Secure Razorpay checkout — slot is confirmed instantly on success."
                        : "Select a service with a fixed price to enable online payment."}
                    </div>

                    {paymentChoice === "now" && paymentBreakdown && (
                      <div
                        style={{
                          marginTop: "0.5rem",
                          padding: "0.5rem 0.65rem",
                          background: "var(--surface-hover, var(--bg-color))",
                          border: "1px solid var(--border-color)",
                          borderRadius: 6,
                          fontSize: "0.78rem",
                          color: "var(--text-secondary)",
                          display: "flex",
                          flexDirection: "column",
                          gap: "0.2rem",
                        }}
                      >
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                          }}
                        >
                          <span>Service fee</span>
                          <span>
                            ₹{paymentBreakdown.base.toLocaleString("en-IN")}
                          </span>
                        </div>
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                          }}
                        >
                          <span>GST (18%)</span>
                          <span>
                            ₹{paymentBreakdown.tax.toLocaleString("en-IN")}
                          </span>
                        </div>
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                          }}
                        >
                          <span>Convenience fee</span>
                          <span>₹{paymentBreakdown.fee}</span>
                        </div>
                        <div
                          style={{
                            display: "flex",
                            justifyContent: "space-between",
                            marginTop: "0.25rem",
                            paddingTop: "0.35rem",
                            borderTop: "1px solid var(--border-color)",
                            fontWeight: 600,
                            color: "var(--text-primary)",
                          }}
                        >
                          <span>Total</span>
                          <span>
                            ₹{paymentBreakdown.total.toLocaleString("en-IN")}
                          </span>
                        </div>
                      </div>
                    )}
                  </div>
                </label>
              </div>
            )}
            {/* Submit Button. Required: reason + time. Doctor + service +
                membership are all optional. While the Payment block above
                is disabled, paymentChoice stays at its 'later' default so
                the button copy always reads "Confirm Appointment". */}
            {(() => {
              const canSubmit =
                !submitting &&
                formData.reason.trim() &&
                formData.appointmentTime &&
                (!isStaffBooking || (
                  canStaffBookForPatient
                  && selectedPatient
                  && !patientContextLoading
                ));
              const payNowLabel = paymentBreakdown
                ? `Pay ₹${paymentBreakdown.total.toLocaleString("en-IN")} & Confirm`
                : "Confirm Appointment";
              const idleLabel =
                paymentChoice === "now" ? payNowLabel : "Confirm Appointment";
              const busyLabel =
                paymentChoice === "now" ? "Starting payment…" : "Booking…";
              return (
                <button
                  type="submit"
                  // .btn-primary carries the per-vertical CTA fill (generic
                  // blue gradient, wellness peach->gold). The old inline
                  // `background: var(--primary-color)` overrode it, and in
                  // the wellness theme --primary-color is #1F2220 (the dark
                  // charcoal used for the hero/sidebar), so on the dark
                  // portal the button rendered black-on-black. No inline
                  // background here at all: the theme owns the fill, which
                  // is what makes it legible in light AND dark mode.
                  className="btn-primary"
                  disabled={!canSubmit}
                  style={{
                    width: "100%",
                    padding: "0.85rem 1.5rem",
                    borderRadius: 8,
                    fontWeight: 600,
                    fontSize: "0.95rem",
                    cursor: canSubmit ? "pointer" : "not-allowed",
                    // Disabled = the same fill de-saturated, rather than a
                    // hardcoded #999 that read as "dark grey" on light mode
                    // and "light grey" on dark.
                    opacity: canSubmit ? 1 : 0.5,
                    filter: canSubmit ? "none" : "grayscale(1)",
                    boxShadow: canSubmit ? undefined : "none",
                    transform: canSubmit ? undefined : "none",
                  }}
                >
                  {submitting ? busyLabel : idleLabel}
                </button>
              );
            })()}
          </form>
        </div>

        {/* My Appointments */}
        <div
          data-testid="book-appointment-list-card"
          style={{
            ...BOOKING_PANEL_STYLE,
          }}
        >
          <h2
            style={{
              fontSize: "1.2rem",
              fontWeight: 600,
              marginBottom: "1.5rem",
              display: "flex",
              alignItems: "center",
              gap: "0.5rem",
            }}
          >
            <Clock size={20} /> {isStaffBooking
              ? selectedPatient ? `${selectedPatient.name}'s Appointments` : "Patient Appointments"
              : "My Appointments"}
          </h2>

          {isStaffBooking && !selectedPatient ? (
            <div data-testid="book-appointment-empty-state" style={{ ...EMPTY_STATE_STYLE }}>
              <Calendar size={32} style={{ opacity: 0.5, margin: "0 auto 1rem" }} />
              <p>Select a patient to view their appointments</p>
              <p style={{ fontSize: "0.85rem", marginTop: "0.5rem" }}>
                Search for an existing patient or add a walk-in patient.
              </p>
            </div>
          ) : patientContextLoading ? (
            <div role="status" style={{ ...EMPTY_STATE_STYLE }}>Loading patient appointments…</div>
          ) : appointmentsToShow.length === 0 ? (
            <div
              data-testid="book-appointment-empty-state"
              style={{
                ...EMPTY_STATE_STYLE,
              }}
            >
              <Calendar
                size={32}
                style={{ opacity: 0.5, margin: "0 auto 1rem" }}
              />
              <p>{isStaffBooking ? "No upcoming appointments for this patient" : "No appointments booked yet"}</p>
              <p style={{ fontSize: "0.85rem", marginTop: "0.5rem" }}>
                {isStaffBooking
                  ? "Schedule an appointment for this patient using the form on the left"
                  : "Schedule your first appointment using the form on the left"}
              </p>
            </div>
          ) : (
            <div
              data-testid="my-appointments-scroll"
              style={{
                display: "flex",
                flexDirection: "column",
                gap: "1rem",
                // Cap the list height so the panel doesn't stretch
                // indefinitely as the patient accumulates appointments.
                // Cards beyond the cap scroll inside this container
                // instead of pushing the booking form off-screen on
                // shorter viewports.
                maxHeight: "60vh",
                overflowY: "auto",
                // Pad the right edge so the scrollbar doesn't clip the
                // card border, and reserve gutter even when the scrollbar
                // is hidden (overlay-scrollbar OSes) to avoid layout
                // shift between scrollable / non-scrollable states.
                paddingRight: "0.5rem",
                scrollbarWidth: "thin",
                scrollbarColor: "var(--border-color) transparent",
                scrollbarGutter: "stable",
              }}
            >
              {appointmentsToShow.map((apt) => (
                <div
                  key={apt.id}
                  data-testid={`book-appointment-item-${apt.id}`}
                  style={{
                    ...APPOINTMENT_CARD_STYLE,
                  }}
                >
                  <div>
                    <div
                      style={{
                        fontWeight: 600,
                        fontSize: "0.95rem",
                        marginBottom: "0.5rem",
                      }}
                    >
                      {apt.doctorAssigned === false
                        ? apt.doctorName
                        : `Dr. ${apt.doctorName}`}
                    </div>
                    <div
                      style={{
                        fontSize: "0.85rem",
                        color: "var(--text-secondary)",
                        marginBottom: "0.25rem",
                      }}
                    >
                      📋 {apt.serviceName}
                    </div>
                    {apt.reason && (
                      <div
                        style={{
                          fontSize: "0.82rem",
                          color: "var(--text-secondary)",
                          marginBottom: "0.25rem",
                          fontStyle: "italic",
                        }}
                      >
                        💬 {apt.reason}
                      </div>
                    )}
                    <div
                      style={{
                        fontSize: "0.85rem",
                        color: "var(--text-secondary)",
                        marginBottom: "0.5rem",
                      }}
                    >
                      📅 {new Date(apt.appointmentDate).toLocaleDateString()} at{" "}
                      {new Date(apt.appointmentDate).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </div>
                    <div
                      style={{
                        fontSize: "0.8rem",
                        display: "inline-block",
                        padding: "0.25rem 0.75rem",
                        background:
                          apt.status === "booked"
                            ? "rgba(59,130,246,0.2)"
                            : "rgba(107,114,128,0.2)",
                        color: apt.status === "booked" ? "#3b82f6" : "#6b7280",
                        borderRadius: 4,
                        textTransform: "capitalize",
                        fontWeight: 500,
                      }}
                    >
                      {apt.status}
                    </div>
                  </div>
                  {!isStaffBooking && apt.status === "booked" && (
                    <button
                      onClick={() => handleCancelAppointment(apt.id)}
                      style={{
                        padding: "0.5rem 1rem",
                        background: "rgba(239,68,68,0.1)",
                        color: "#ef4444",
                        border: "1px solid rgba(239,68,68,0.3)",
                        borderRadius: 6,
                        cursor: "pointer",
                        fontSize: "0.8rem",
                        fontWeight: 500,
                        whiteSpace: "nowrap",
                      }}
                    >
                      Cancel
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
      {showAddPatient && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="walk-in-patient-title"
          style={{
            position: "fixed",
            inset: 0,
            zIndex: 10000,
            background: "var(--overlay-bg, rgba(0,0,0,0.55))",
            display: "grid",
            placeItems: "center",
            padding: "1rem",
          }}
        >
          <div className="card" style={{ width: "min(480px, 100%)", padding: "1.25rem", display: "grid", gap: "0.8rem" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h2 id="walk-in-patient-title" style={{ margin: 0, fontSize: "1.1rem" }}>Add walk-in patient</h2>
              <button type="button" aria-label="Close add patient" onClick={() => setShowAddPatient(false)} style={{ ...FIELD_STYLE, width: "auto", cursor: "pointer" }}>Close</button>
            </div>
            <label style={{ display: "grid", gap: "0.35rem", fontSize: "0.85rem" }}>
              Patient name *
              <input
                autoFocus
                aria-label="Patient name"
                value={newPatient.name}
                onChange={(event) => setNewPatient({ ...newPatient, name: event.target.value })}
                maxLength={191}
                required
                style={FIELD_STYLE}
              />
            </label>
            <label style={{ display: "grid", gap: "0.35rem", fontSize: "0.85rem" }}>
              Phone *
              <input
                aria-label="Patient phone"
                type="tel"
                required
                value={newPatient.phone}
                onChange={(event) => setNewPatient({ ...newPatient, phone: event.target.value })}
                style={FIELD_STYLE}
              />
            </label>
            <label style={{ display: "grid", gap: "0.35rem", fontSize: "0.85rem" }}>
              Email (optional)
              <input
                aria-label="Patient email"
                type="email"
                value={newPatient.email}
                onChange={(event) => setNewPatient({ ...newPatient, email: event.target.value })}
                style={FIELD_STYLE}
              />
            </label>
            <div style={{ display: "flex", justifyContent: "flex-end", gap: "0.5rem" }}>
              <button type="button" onClick={() => setShowAddPatient(false)} style={{ ...FIELD_STYLE, width: "auto", cursor: "pointer" }}>Cancel</button>
              <button
                type="button"
                className="btn-primary"
                disabled={!newPatient.name.trim() || !newPatient.phone.trim() || creatingPatient}
                onClick={handleCreateWalkInPatient}
                style={{ width: "auto", cursor: creatingPatient ? "wait" : "pointer" }}
              >
                {creatingPatient ? "Saving…" : "Save patient"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
