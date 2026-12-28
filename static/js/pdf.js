/* Real client-side PDF report generator matching the clean GiriRaksha style in the video */
window.PDFExporter = {
  _header(doc, subtitle) {
    doc.setFillColor(12, 34, 42);
    doc.rect(0, 0, 210, 34, "F");
    doc.setTextColor(255, 255, 255);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(22);
    doc.text("LANDguard3", 14, 17);
    doc.setFontSize(8.5);
    doc.setFont("helvetica", "bold");
    doc.setTextColor(110, 231, 183);
    doc.text(subtitle, 14, 24);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(180, 200, 208);
    doc.text(`GENERATED: ${new Date().toLocaleString()}   |   PS 26001 · AI-BASED EARLY WARNING (NER)`, 14, 29.5);
  },

  exportInspection(data) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: "mm", format: "a4" });
    this._header(doc, "TERRAIN INSPECTION & LANDSLIDE RISK REPORT");

    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.text("Location Telemetry Summary", 14, 46);

    doc.autoTable({
      startY: 50,
      theme: "grid",
      headStyles: { fillColor: [16, 48, 56], textColor: 255, fontSize: 9 },
      bodyStyles: { fontSize: 9.5, textColor: [30, 41, 59] },
      head: [["Parameter", "Observed / Predicted Value"]],
      body: [
        ["Zone Name", data.name || "Terrain Pin"],
        ["State / Highway", `${data.state || "NER"} · ${data.highway || "Corridor"}`],
        ["GPS Coordinates", `${data.lat}, ${data.lng}`],
        ["Forecast Window", data.timeline || "Today"],
        ["ML Risk Score", `${data.risk_score}/100 (${data.risk_level})`],
        ["Factor of Safety (FS)", `${data.factor_of_safety}`],
        ["Slope Gradient", `${data.slope_deg}°`],
        ["Rainfall (4h / 24h)", `${data.rainfall_4h} mm / ${data.rainfall_24h || "-"} mm`],
        ["Soil Moisture", `${data.soil_moisture}%`],
        ["Elevation / NDVI", `${data.elevation_m} m  ·  NDVI ${data.ndvi}`],
        ["Nearest Response Unit", data.nearest_unit || "SDRF / NDRF"],
        ["Model / Source", `${data.model_version || "RF-NER-v2.6"} (${data.data_source || "Telemetry"})`],
      ],
    });

    const y1 = doc.lastAutoTable.finalY + 10;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text("AI Safety Recommendation", 14, y1);
    doc.setFillColor(236, 253, 245);
    doc.roundedRect(14, y1 + 3, 182, 24, 2, 2, "F");
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9.5);
    doc.setTextColor(6, 78, 59);
    const wrapped = doc.splitTextToSize(data.ai_suggestion || data.recommended_action || "", 172);
    doc.text(wrapped, 19, y1 + 11);

    if (data.contributions && data.contributions.length) {
      doc.setTextColor(15, 23, 42);
      doc.setFont("helvetica", "bold");
      doc.setFontSize(12);
      doc.text("Explainable AI Factor Contributions", 14, y1 + 38);
      doc.autoTable({
        startY: y1 + 42,
        theme: "striped",
        headStyles: { fillColor: [30, 41, 59], fontSize: 8.5 },
        bodyStyles: { fontSize: 8.5 },
        head: [["Driver Factor", "Reading", "Relative Impact Pts"]],
        body: data.contributions.map((c) => [c.feature, c.value, `+${c.impact}`]),
      });
    }

    const safe = (data.name || "Terrain_Inspection").replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 38);
    doc.save(`LANDguard3_Report_${safe}.pdf`);
  },

  exportRoute(route) {
    const { jsPDF } = window.jspdf;
    const doc = new jsPDF({ unit: "mm", format: "a4" });
    this._header(doc, "SAFE ROUTE PLANNING RISK REPORT");

    doc.setTextColor(15, 23, 42);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.text("Route Details", 14, 46);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(10);
    doc.text(`Origin / Start:      ${route.origin}`, 14, 54);
    doc.text(`Destination:         ${route.destination}`, 14, 60);
    doc.text(`Total Distance:      ${route.total_distance_km} km`, 14, 66);
    doc.text(`Est. Duration:       ${route.estimated_duration_min} min`, 14, 72);
    doc.text(`Max Landslide Risk:  ${route.max_risk_score}/100  (${route.overall_status})`, 14, 78);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(12);
    doc.text("Corridor Hazards & Risk Points", 14, 90);

    doc.autoTable({
      startY: 94,
      theme: "striped",
      headStyles: { fillColor: [18, 42, 50], textColor: 255, fontSize: 8.5 },
      bodyStyles: { fontSize: 8, textColor: [30, 41, 59] },
      head: [["Distance", "Coordinates", "Risk Score", "Recommended Action"]],
      body: route.checkpoints.map((p) => [
        `${p.distance_km} km`,
        `${p.lat.toFixed(5)}, ${p.lng.toFixed(5)}`,
        `${p.risk_score}/100`,
        p.recommended_action,
      ]),
    });

    const safeDest = (route.destination || "Route").replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 32);
    doc.save(`LANDguard3_Route_Report_${safeDest}.pdf`);
  }
};
