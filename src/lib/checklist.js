// =============================================================================
// checklist.js - FR-HSE-07 safety checklist (copied from the web Popup.js).
// ptw_data.checklist stores answers by question id (q1..q49); the API sends the
// question text with each answer so the app does not need its own copy.
// =============================================================================

const MASTER_CHECKLIST = [
    // Common Checks (Always shown)
    { id: 'q1', category: 'Common Checks to be done for all work and General Work', trigger: 'Always', text: '1. Has the worker been trained for this task?' },
    { id: 'q2', category: 'Common Checks to be done for all work and General Work', trigger: 'Always', text: '2. Are all tools and equipment inspected for (ELCB, or industrial socket and double insulated tools) and safe to use as per equipment-specific checklist (e.g. tool inspection checklist)?' },
    { id: 'q3', category: 'Common Checks to be done for all work and General Work', trigger: 'Always', text: '3. Is Housekeeping done and are the pits/sumps/trenches nearby covered properly to avoid slip/trip/fall hazards?' },
    { id: 'q4', category: 'Common Checks to be done for all work and General Work', trigger: 'Always', text: '4. Are existing control measures as mentioned in JSA adequate to conducting work in a safe manner?' },
    { id: 'q5', category: 'Common Checks to be done for all work and General Work', trigger: 'Always', text: '5. Sufficient Lighting and ventilation provided?' },
    { id: 'q6', category: 'Common Checks to be done for all work and General Work', trigger: 'Always', text: '6. Is the necessary barricade and warning signage in place (e.g. Caution boards, Appropriate barrication tape)?' },
    { id: 'q7', category: 'Common Checks to be done for all work and General Work', trigger: 'Always', text: '7. Are emergency exits accessible? Are emergency protocols communicated to all?' },
    { id: 'q8', category: 'Common Checks to be done for all work and General Work', trigger: 'Always', text: '8. Is all PPEs used appropriate for the work as specified in the JSA / Permit to work and inspected?' },
    // Hot Work
    { id: 'q9', category: 'Hot work', trigger: 'Hot Work', text: '1. Are combustible or flammable materials identified and removed within a 10-meter radius?' },
    { id: 'q10', category: 'Hot work', trigger: 'Hot Work', text: '2. Is fire protection provided for combustible materials, flammables, and cylinders that cannot be removed?' },
    { id: 'q11', category: 'Hot work', trigger: 'Hot Work', text: '3. Are gas cylinders, hoses, and nozzles in good condition, equipped with safety measures including pressure gauges and flashback arrestors on both sides of the nozzle, and appropriately guarded where necessary?' },
    { id: 'q12', category: 'Hot work', trigger: 'Hot Work', text: '4. Is appropriate fire fighting equipment available (Fire Extinguishers/Fire Blankets/Fire Buckets/Fire Hydrants/Fire Alarms and Detectors/Sprinkler Systems)?' },
    { id: 'q13', category: 'Hot work', trigger: 'Hot Work', text: '5. Are the smoke detectors protected to avoid False alarms?' },
    { id: 'q14', category: 'Hot work', trigger: 'Hot Work', text: '6. Is a dedicated fire watcher in place and trained?' },
    // Electrical Work
    { id: 'q15', category: 'Electrical work', trigger: 'Electrical Work', text: '1. Is the FRP ladder used wherever required? Is a proper working platform ensured (wherever required)?' },
    { id: 'q16', category: 'Electrical work', trigger: 'Electrical Work', text: '2. Is an HV and LV detector used to ensure a zero energy state?' },
    { id: 'q17', category: 'Electrical work', trigger: 'Electrical Work', text: '3. Has the consumer/company side HT AB switch been switched off, earthed, and Lockout/Tagout (LOTO) procedures applied before commencing work on subsequent HT side equipment?' },
    { id: 'q18', category: 'Electrical work', trigger: 'Electrical Work', text: '4. Have Lockout/Tagout (LOTO) procedures been implemented to ensure equipment and capacitors are free of residual energy, specifically using appropriate discharge rods or earthing trolleys?' },
    { id: 'q19', category: 'Electrical work', trigger: 'Electrical Work', text: '5. Are Rubber Mats provided as per IS 15652? Are they in good condition?' },
    // Height Work
    { id: 'q20', category: 'Height work', trigger: 'Height Work', text: '1. Are all the members required to work at height medically fit, trained, assessed and certified?' },
    { id: 'q21', category: 'Height work', trigger: 'Height Work', text: '2. Is proper fixed support/structure available/lifeline provided for anchoring the safety belt and safety measures provided for work above 1.8 meters?' },
    { id: 'q22', category: 'Height work', trigger: 'Height Work', text: '3. Are tools/materials secured with a rope, carried in a Toolbag tied to a rope, or attached to the person with a tool belt?' },
    { id: 'q23', category: 'Height work', trigger: 'Height Work', text: '4. Ensure scaffolding or aerial work platforms (boom/scissor lifts) are securely positioned, with stable bases, safe access, adequate platforms, proper guardrails, toe guards, functioning wheel locks (for mobile scaffolds), in good condition, and green tagged for safe use.' },
    { id: 'q24', category: 'Height work', trigger: 'Height Work', text: '5. Check if the ladder is in good condition, green tagged ("Safe for Use"), secured at the top, extends (Approx 1m), and ensures 3-point contact while climbing.' },
    { id: 'q25', category: 'Height work', trigger: 'Height Work', text: '6. Boom/scissor lift — Emergency control, load details & trained operator?' },
    // Tanker Unloading
    { id: 'q26', category: 'Unloading tanker containing flammable liquid/gas to storage tank', trigger: 'Tanker Unloading', text: '1. Are all valid and relevant documents like Driver and vehicle documents verified and checked?' },
    { id: 'q27', category: 'Unloading tanker containing flammable liquid/gas to storage tank', trigger: 'Tanker Unloading', text: '2. Is the Spark Arrestor fixed to the exhaust pipe of the tanker?' },
    { id: 'q28', category: 'Unloading tanker containing flammable liquid/gas to storage tank', trigger: 'Tanker Unloading', text: '3. Is earthing and bonding done to the tanker to avoid static energy discharge?' },
    { id: 'q29', category: 'Unloading tanker containing flammable liquid/gas to storage tank', trigger: 'Tanker Unloading', text: '4. Is Secondary Containment provided at the Tanker & pump connection point to collect leakages (if any) and thus avoid land contamination?' },
    { id: 'q30', category: 'Unloading tanker containing flammable liquid/gas to storage tank', trigger: 'Tanker Unloading', text: '5. Have the lids and vents of the tanker been kept open, and have all required valves been opened or closed as per the line diagram for the unloading operation?' },
    { id: 'q31', category: 'Unloading tanker containing flammable liquid/gas to storage tank', trigger: 'Tanker Unloading', text: '6. Is static discharge done by the person holding the discharge rod provided?' },
    { id: 'q32', category: 'Unloading tanker containing flammable liquid/gas to storage tank', trigger: 'Tanker Unloading', text: '7. Is a Spill Kit kept readily available to absorb the spillages if any?' },
    // Excavation
    { id: 'q33', category: 'Excavation work', trigger: 'Excavation work', text: '1. Are all valid and relevant documents like License, and Earthmover documents verified and checked?' },
    { id: 'q34', category: 'Excavation work', trigger: 'Excavation work', text: '2. Is nearby Structures and buildings verified and considered safe to work?' },
    { id: 'q35', category: 'Excavation work', trigger: 'Excavation work', text: '3. Are relevant excavation protection methods used to avoid cave-ins and slide-overs to protect the employees and machinery?' },
    { id: 'q36', category: 'Excavation work', trigger: 'Excavation work', text: '4. Is heavy vehicles and the excavation work done at a safe distance of 3m from the area to avoid collapse?' },
    { id: 'q37', category: 'Excavation work', trigger: 'Excavation work', text: '5. Have underground utilities and electrical supplies been isolated and covered according to drawings, and have obstacles like overhead power lines been checked to ensure unrestricted vehicle access?' },
    { id: 'q38', category: 'Excavation work', trigger: 'Excavation work', text: '6. Is a Signalman available and trained to provide a signal?' },
    // Lifting / Shifting
    { id: 'q39', category: 'Lifting/Shifting heavy equipment/machinery/material', trigger: 'Lifting/Shifting Heavy Equipment', text: '1. Are the lifting tools & tackles used found in good condition (no defects observed)?' },
    { id: 'q40', category: 'Lifting/Shifting heavy equipment/machinery/material', trigger: 'Lifting/Shifting Heavy Equipment', text: '2. Are all valid and relevant documents like Driver and vehicle documents verified and checked?' },
    { id: 'q41', category: 'Lifting/Shifting heavy equipment/machinery/material', trigger: 'Lifting/Shifting Heavy Equipment', text: '3. Is a signalman deployed to guide the crane operator and riggers while equipment is being shifted/moved through the crane?' },
    { id: 'q42', category: 'Lifting/Shifting heavy equipment/machinery/material', trigger: 'Lifting/Shifting Heavy Equipment', text: '4. Ensure there are no obstacles on the route and that the overhead power lines/road/floor/surface are safe for moving with lifting equipment.' },
    { id: 'q43', category: 'Lifting/Shifting heavy equipment/machinery/material', trigger: 'Lifting/Shifting Heavy Equipment', text: '5. Ensure the lift area is clear of machinery, piping, or live electrical lines, if not clear protection has been given.' },
    { id: 'q44', category: 'Lifting/Shifting heavy equipment/machinery/material', trigger: 'Lifting/Shifting Heavy Equipment', text: '6. Are the lifting plans attached?' },
    // Confined space
    { id: 'q45', category: 'Confined work', trigger: 'Confined space', text: '1. Is the atmosphere in the confined space tested for hazardous or flammable gasses using a multi-gas analyser, ensuring that the Lower Explosive Limit (LEL) is within 0-10%?' },
    { id: 'q46', category: 'Confined work', trigger: 'Confined space', text: '2. Is appropriate oxygen concentration available in the confined area (19.5 to 22.5%)?' },
    { id: 'q47', category: 'Confined work', trigger: 'Confined space', text: '3. Confined space purged with air using a blower for a minimum of 2 hours?' },
    { id: 'q48', category: 'Confined work', trigger: 'Confined space', text: '4. Is the signalling and communicating method known by both entrant and attendant?' },
    { id: 'q49', category: 'Confined work', trigger: 'Confined space', text: '5. Is a SCBA required for entry, and is it readily available for use?' }
];

const BY_ID = Object.fromEntries(MASTER_CHECKLIST.map((q, i) => [q.id, { ...q, order: i }]));

/** [{ category, items: [{ id, text, answer }] }] in form order; 'No' answers flagged. */
function groupAnswers(answers) {
    const rows = Object.entries(answers && typeof answers === 'object' ? answers : {})
        .map(([id, answer]) => ({ q: BY_ID[id] || { id, category: 'Other', text: `Question ${id}`, order: 999 }, answer: String(answer ?? '') }))
        .sort((a, b) => a.q.order - b.q.order);
    const groups = [];
    for (const { q, answer } of rows) {
        let g = groups.find((x) => x.category === q.category);
        if (!g) groups.push((g = { category: q.category, items: [] }));
        g.items.push({ id: q.id, text: q.text, answer });
    }
    return groups;
}

module.exports = { MASTER_CHECKLIST, groupAnswers };
