import PatientProfile from '../models/PatientProfile.js';
import MedicalCondition from '../models/MedicalCondition.js';
import Allergy from '../models/Allergy.js';
import Prescription from '../models/Prescription.js';
import Consultation from '../models/Consultation.js';
import LabReport from '../models/LabReport.js';
import MedicalHistory from '../models/MedicalHistory.js';
import HealthMeasurement from '../models/HealthMeasurement.js';
import { callGeminiJSON, getGcpStatus } from '../services/gcpService.js';
import { getCloudSqlStatus } from '../services/cloudSqlService.js';

const resolvePatientProfile = async (patientId, user) => {
  if (patientId === 'me' && user.role === 'patient') {
    return PatientProfile.findOne({ user: user._id });
  }
  if (patientId.startsWith('MV-PAT-')) {
    return PatientProfile.findOne({ patientId: patientId.toUpperCase() });
  }
  return PatientProfile.findById(patientId);
};

// @desc    Generate structured clinical summary from patient's documented records (powered by Google Gemini AI with fallback)
// @route   POST /api/ai/summarize-history/:patientId
export const summarizeHistory = async (req, res, next) => {
  try {
    const { patientId } = req.params;
    const patient = await resolvePatientProfile(patientId, req.user);

    if (!patient) {
      return res.status(404).json({ success: false, message: 'Patient not found.' });
    }

    const [conditions, allergies, prescriptions, consultations, history, reports] = await Promise.all([
      MedicalCondition.find({ patient: patient._id }),
      Allergy.find({ patient: patient._id }),
      Prescription.find({ patient: patient._id }),
      Consultation.find({ patient: patient._id, status: 'completed' }).sort({ date: -1 }).limit(5),
      MedicalHistory.findOne({ patient: patient._id }),
      LabReport.find({ patient: patient._id }).sort({ testDate: -1 }).limit(5),
    ]);

    const activeConditionsList = conditions
      .filter((c) => ['Active', 'Under Treatment', 'Chronic'].includes(c.status))
      .map((c) => `${c.conditionName} (${c.status}, diagnosed ${new Date(c.diagnosisDate).getFullYear()})`);

    const allergiesList = allergies.map(
      (a) => `${a.allergyName} (${a.allergyType}, Reaction: ${a.reaction}, Severity: ${a.severity})`
    );

    const activeMeds = [];
    const pastMeds = [];
    prescriptions.forEach((rx) => {
      rx.medicines?.forEach((m) => {
        const item = `${m.name} (${m.dosage}, ${m.frequency}) - prescribed for ${rx.diagnosisName || 'treatment'}`;
        if (m.status === 'Active') activeMeds.push(item);
        else pastMeds.push(item);
      });
    });

    const surgeriesList = (history?.surgeries || []).map(
      (s) => `${s.surgeryName} (${new Date(s.date).getFullYear()}, Outcome: ${s.outcome})`
    );
    const pastDiseasesList = (history?.pastDiseases || []).map((d) => `${d.diseaseName} (${d.outcome})`);

    const recentVisits = consultations.map(
      (c) =>
        `${new Date(c.date).toLocaleDateString()}: ${c.visitType} - Complaint: "${c.chiefComplaint}". Assessment: ${
          c.notes?.assessment || 'Reviewed'
        }`
    );

    const recentTestNames = reports.map(
      (r) =>
        `${r.reportName} (${r.testType}, ${new Date(r.testDate).toLocaleDateString()}): ${
          r.resultSummary || 'Report filed'
        }`
    );

    // Invoke Google Gemini AI for intelligent clinical synthesis
    const geminiResult = await callGeminiJSON({
      systemInstruction:
        'You are a clinical medical documentation summarizer inside MediVault EHR. Strictly synthesize ONLY the documented facts provided—never invent diagnoses, allergies, or medications. Return valid JSON with keys: clinicalImpression (string, 2-3 clear sentences), keyRiskAlerts (array of strings), careContinuityNotes (string).',
      prompt: JSON.stringify({
        patientId: patient.patientId,
        bloodGroup: patient.bloodGroup,
        activeConditions: activeConditionsList,
        pastConditions: pastDiseasesList,
        allergies: allergiesList,
        activeMedications: activeMeds,
        pastMedications: pastMeds.slice(0, 5),
        surgeries: surgeriesList,
        recentConsultations: recentVisits,
        recentReports: recentTestNames,
      }),
    });

    const aiImpression =
      geminiResult.usedGemini && geminiResult.data?.clinicalImpression
        ? geminiResult.data.clinicalImpression
        : `Patient profile holds ${conditions.length} total conditions, ${allergies.length} documented allergies, and ${prescriptions.length} historical prescription records.`;

    const structuredSummary = {
      notice:
        'AI-generated summary based strictly on documented records. Please verify against original clinical records.',
      aiProvider: geminiResult.provider,
      aiModel: geminiResult.model,
      generatedByGemini: geminiResult.usedGemini,
      currentConditions:
        activeConditionsList.length > 0 ? activeConditionsList : ['No active chronic conditions documented.'],
      previousConditions:
        pastDiseasesList.length > 0 ? pastDiseasesList : ['No resolved past diseases documented.'],
      allergies: allergiesList.length > 0 ? allergiesList : ['No known drug or environmental allergies documented.'],
      currentMedications: activeMeds.length > 0 ? activeMeds : ['No active prescription medications.'],
      pastMedications: pastMeds.length > 0 ? pastMeds.slice(0, 5) : ['No past medications on file.'],
      previousSurgeries: surgeriesList.length > 0 ? surgeriesList : ['No surgical history recorded.'],
      recentConsultations:
        recentVisits.length > 0 ? recentVisits : ['No prior consultations recorded on MediVault.'],
      relevantReports:
        recentTestNames.length > 0 ? recentTestNames : ['No diagnostic laboratory reports on file.'],
      clinicalImpression: aiImpression,
      keyRiskAlerts: geminiResult.data?.keyRiskAlerts || [],
      careContinuityNotes: geminiResult.data?.careContinuityNotes || null,
    };

    res.status(200).json({
      success: true,
      data: structuredSummary,
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Explain diagnostic lab report in clear patient-accessible terms (powered by Google Gemini AI)
// @route   POST /api/ai/explain-report/:reportId
export const explainReport = async (req, res, next) => {
  try {
    const { reportId } = req.params;

    const query = reportId.startsWith('MV-REP-')
      ? { reportId: reportId.toUpperCase() }
      : { _id: reportId };

    const report = await LabReport.findOne(query);
    if (!report) {
      return res.status(404).json({ success: false, message: 'Report not found.' });
    }

    const geminiResult = await callGeminiJSON({
      systemInstruction:
        'You are a compassionate clinical educator explaining a laboratory report to a patient in plain, reassuring English without diagnosing or changing treatments. Return valid JSON with keys: educationalTerms (array of {term, explanation}) and resultsBreakdown (array of {testName, value, laboratoryRange, status, simpleExplanation}) matching the input metrics.',
      prompt: JSON.stringify({
        reportName: report.reportName,
        testType: report.testType,
        laboratory: report.laboratory,
        originalSummary: report.resultSummary,
        structuredResults: report.structuredResults || [],
      }),
    });

    const fallbackTerms = [
      {
        term: report.testType,
        explanation:
          'Diagnostic test category that measures specific biological indicators in your body to assist your healthcare provider in clinical evaluation.',
      },
      {
        term: 'Reference Range',
        explanation:
          'The span of normal expected values established by the specific laboratory based on healthy populations.',
      },
    ];

    const fallbackResults = (report.structuredResults || []).map((r) => ({
      testName: r.testName,
      value: `${r.value} ${r.unit}`,
      laboratoryRange: r.referenceRange || 'Supplied by laboratory',
      status: r.flag || 'Normal',
      simpleExplanation: `Measured level of ${r.testName}. Status: ${r.flag}. Please consult with your physician to discuss what this indicates in the context of your overall health.`,
    }));

    const educationalTerms =
      geminiResult.usedGemini && Array.isArray(geminiResult.data?.educationalTerms)
        ? geminiResult.data.educationalTerms
        : fallbackTerms;

    const resultsExplanation =
      geminiResult.usedGemini && Array.isArray(geminiResult.data?.resultsBreakdown)
        ? geminiResult.data.resultsBreakdown
        : fallbackResults;

    res.status(200).json({
      success: true,
      data: {
        reportName: report.reportName,
        testType: report.testType,
        laboratory: report.laboratory,
        testDate: report.testDate,
        originalSummary: report.resultSummary,
        aiProvider: geminiResult.provider,
        aiModel: geminiResult.model,
        generatedByGemini: geminiResult.usedGemini,
        educationalTerms,
        resultsBreakdown: resultsExplanation,
        disclaimer:
          'Educational assistance only. This summary does not constitute medical diagnosis, treatment advice, or prescription modification. Only your doctor can interpret laboratory values in relation to your physical symptoms and clinical history.',
      },
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Analyze active medications, proposed medication, and allergies for safety interactions (Google Gemini AI)
// @route   POST /api/ai/check-interactions/:patientId
export const checkInteractions = async (req, res, next) => {
  try {
    const { patientId } = req.params;
    const { proposedMedication } = req.body || {};

    const patient = await resolvePatientProfile(patientId, req.user);
    if (!patient) {
      return res.status(404).json({ success: false, message: 'Patient not found.' });
    }

    const [prescriptions, allergies, conditions] = await Promise.all([
      Prescription.find({ patient: patient._id }),
      Allergy.find({ patient: patient._id }),
      MedicalCondition.find({ patient: patient._id }),
    ]);

    const activeMedicines = [];
    prescriptions.forEach((rx) => {
      rx.medicines?.forEach((m) => {
        if (m.status === 'Active') {
          activeMedicines.push({
            name: m.name,
            dosage: m.dosage,
            frequency: m.frequency,
          });
        }
      });
    });

    const allergyNames = allergies.map((a) => ({
      name: a.allergyName,
      type: a.allergyType,
      severity: a.severity,
      reaction: a.reaction,
    }));

    const conditionNames = conditions
      .filter((c) => ['Active', 'Under Treatment', 'Chronic'].includes(c.status))
      .map((c) => c.conditionName);

    const geminiResult = await callGeminiJSON({
      systemInstruction:
        'You are a clinical pharmacology decision-support assistant. Evaluate documented active medications, optional proposed medication, allergies, and conditions for potential drug-drug, drug-allergy, or drug-condition interactions. Return strictly valid JSON with keys: overallSafetyStatus ("Safe" | "Monitor" | "Caution" | "High Risk"), summary (string), alerts (array of { severity: "High" | "Moderate" | "Low", pair: string, description: string, clinicalRecommendation: string }).',
      prompt: JSON.stringify({
        activeMedicines,
        proposedMedication: proposedMedication || null,
        allergies: allergyNames,
        activeConditions: conditionNames,
      }),
    });

    // Deterministic clinical rule fallback if Gemini API key is absent
    let alerts = [];
    let overallSafetyStatus = 'Safe';
    let summary = 'No major drug-drug or drug-allergy conflicts detected among documented active therapies.';

    if (geminiResult.usedGemini && geminiResult.data) {
      alerts = Array.isArray(geminiResult.data.alerts) ? geminiResult.data.alerts : [];
      overallSafetyStatus = geminiResult.data.overallSafetyStatus || 'Safe';
      summary = geminiResult.data.summary || summary;
    } else {
      const medListLower = [
        ...activeMedicines.map((m) => m.name.toLowerCase()),
        ...(proposedMedication ? [proposedMedication.toLowerCase()] : []),
      ];

      // Check allergy cross-reactivity (e.g., Penicillin + Amoxicillin/Ampicillin)
      allergyNames.forEach((al) => {
        const alLower = al.name.toLowerCase();
        medListLower.forEach((med) => {
          if (
            med.includes(alLower) ||
            (alLower.includes('penicillin') && (med.includes('amoxicillin') || med.includes('ampicillin'))) ||
            (alLower.includes('sulfa') && med.includes('sulfamethoxazole'))
          ) {
            overallSafetyStatus = 'High Risk';
            alerts.push({
              severity: 'High',
              pair: `${med} × ${al.name} Allergy`,
              description: `Potential allergic hypersensitivity cross-reaction with documented ${al.name} allergy (${al.reaction}).`,
              clinicalRecommendation: 'Avoid prescribing beta-lactam/matching agent; select non-cross-reactive alternative.',
            });
          }
        });
      });

      // Common clinical therapy check (e.g., Asthma + non-selective beta blocker or Aspirin)
      const hasAsthma = conditionNames.some((c) => c.toLowerCase().includes('asthma'));
      if (hasAsthma && medListLower.some((m) => m.includes('propranolol') || m.includes('aspirin') || m.includes('ibuprofen'))) {
        overallSafetyStatus = overallSafetyStatus === 'High Risk' ? 'High Risk' : 'Caution';
        alerts.push({
          severity: 'Moderate',
          pair: 'Bronchial Asthma × NSAID / Beta-Blocker',
          description: 'May trigger bronchospasm or exacerbate reactive airway symptoms in asthma patients.',
          clinicalRecommendation: 'Monitor respiratory status closely or evaluate cardioselective alternatives.',
        });
      }

      // ACE inhibitor + Potassium / NSAID check
      const hasAce = medListLower.some((m) => m.includes('lisinopril') || m.includes('enalapril'));
      const hasNsaid = medListLower.some((m) => m.includes('ibuprofen') || m.includes('naproxen') || m.includes('diclofenac'));
      if (hasAce && hasNsaid) {
        overallSafetyStatus = overallSafetyStatus === 'High Risk' ? 'High Risk' : 'Monitor';
        alerts.push({
          severity: 'Moderate',
          pair: 'ACE Inhibitor × NSAID',
          description: 'Concurrent NSAID use can attenuate antihypertensive effect and increase renal strain.',
          clinicalRecommendation: 'Monitor blood pressure and serum creatinine/eGFR.',
        });
      }

      if (alerts.length > 0) {
        summary = `${alerts.length} clinical safety notice(s) flagged based on documented medications, conditions, and allergies.`;
      }
    }

    res.status(200).json({
      success: true,
      data: {
        patientId: patient.patientId,
        checkedMedicationsCount: activeMedicines.length + (proposedMedication ? 1 : 0),
        allergiesCount: allergyNames.length,
        aiProvider: geminiResult.provider,
        aiModel: geminiResult.model,
        generatedByGemini: geminiResult.usedGemini,
        overallSafetyStatus,
        summary,
        alerts,
        disclaimer:
          'Clinical decision-support only. Attending physicians must validate therapeutic safety against full patient pharmacology.',
      },
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Personalized AI Healthcare Assistant & Care Guidance for Patients (Google Gemini AI)
// @route   POST /api/ai/patient-assistant
export const patientCareAssistant = async (req, res, next) => {
  try {
    const { message = '', mode = 'guidance' } = req.body || {};

    const patient = await PatientProfile.findOne({ user: req.user._id }).populate('user', 'name email');
    if (!patient) {
      return res.status(404).json({ success: false, message: 'Patient profile not found.' });
    }

    const [conditions, allergies, prescriptions, latestVitals, reports] = await Promise.all([
      MedicalCondition.find({ patient: patient._id }),
      Allergy.find({ patient: patient._id }),
      Prescription.find({ patient: patient._id, status: 'Active' }),
      HealthMeasurement.find({ patient: patient._id }).sort({ date: -1 }).limit(3),
      LabReport.find({ patient: patient._id }).sort({ testDate: -1 }).limit(3),
    ]);

    const activeConditions = conditions
      .filter((c) => ['Active', 'Under Treatment', 'Chronic', 'Controlled'].includes(c.status))
      .map((c) => `${c.conditionName} (${c.status}, ${c.severity || 'Mild'})`);

    const documentedAllergies = allergies.map((a) => `${a.allergyName} (${a.severity}: ${a.reaction})`);
    const activeMedications = [];
    prescriptions.forEach((rx) => {
      rx.medicines?.forEach((m) => {
        if (m.status === 'Active') {
          activeMedications.push(`${m.name} ${m.dosage} (${m.frequency}, ${m.timing || ''})`);
        }
      });
    });

    const recentVitalsList = latestVitals.map((v) => ({
      date: new Date(v.date).toLocaleDateString(),
      bp: v.systolicBP && v.diastolicBP ? `${v.systolicBP}/${v.diastolicBP} mmHg` : null,
      heartRate: v.heartRate ? `${v.heartRate} bpm` : null,
      weight: v.weight ? `${v.weight} kg` : null,
      bmi: v.bmi || null,
      bloodGlucose: v.bloodGlucose ? `${v.bloodGlucose} mg/dL` : null,
    }));

    const patientName = patient.user?.name || req.user.name || 'Patient';

    const geminiResult = await callGeminiJSON({
      systemInstruction:
        'You are Medi Vault AI Care Assistant — a supportive, safety-first healthcare wellness guide for patients. ' +
        'Personalize all lifestyle, diet, exercise, monitoring, and safety tips strictly around the patient profile provided. ' +
        'Respond in the same language style as the user question (English, Hindi, or Hinglish if asked in Hindi/Hinglish; otherwise clear friendly English). ' +
        'NEVER diagnose new diseases or prescribe/stop/change medications; advise consulting their attending doctor for clinical changes. ' +
        'Return strictly valid JSON with keys: ' +
        'reply (string, clear 2-4 sentence personalized answer), ' +
        'dailyCareSuggestions (array of { category: string, advice: string }), ' +
        'warningSignsToWatch (array of strings), ' +
        'recommendedNextSteps (array of strings).',
      prompt: JSON.stringify({
        mode,
        userQuestion:
          message.trim() ||
          'Please review my Medi Vault profile, conditions, medications, allergies, and vitals, and guide me with daily healthcare suggestions.',
        patientProfile: {
          name: patientName,
          patientId: patient.patientId,
          bloodGroup: patient.bloodGroup || 'Not recorded',
          activeConditions,
          documentedAllergies,
          activeMedications,
          recentVitals: recentVitalsList,
          recentReportsCount: reports.length,
        },
      }),
    });

    // Tailored fallback guidance if Gemini API is unreachable offline
    const fallbackSuggestions = [];
    if (activeConditions.some((c) => c.toLowerCase().includes('hypertension'))) {
      fallbackSuggestions.push({
        category: 'Heart & Blood Pressure Care',
        advice: 'Follow a low-sodium DASH diet, aim for 30 minutes of brisk walking daily, and log your morning/evening BP in Health Vitals.',
      });
    }
    if (activeConditions.some((c) => c.toLowerCase().includes('asthma'))) {
      fallbackSuggestions.push({
        category: 'Respiratory Protection',
        advice: 'Keep your rescue inhaler accessible, warm up gradually before exercise, and avoid cold dusty triggers.',
      });
    }
    if (documentedAllergies.length > 0) {
      fallbackSuggestions.push({
        category: 'Allergy Vigilance',
        advice: `Always double-check labels and inform pharmacists/clinicians about your allergies: ${documentedAllergies.join(', ')}.`,
      });
    }
    if (fallbackSuggestions.length === 0) {
      fallbackSuggestions.push(
        {
          category: 'Preventive Wellness & Nutrition',
          advice: 'Maintain balanced hydration (2-3L water daily), whole-grain fiber-rich meals, 7-8 hours of sleep, and 150 min/week moderate activity.',
        },
        {
          category: 'Baseline Health Tracking',
          advice: 'Record baseline blood pressure, weight, and heart rate in Medi Vault Health Vitals so doctors have longitudinal trends during visits.',
        }
      );
    }

    const fallbackWarnings = [
      'Seek immediate medical care for chest pain, severe shortness of breath, sudden swelling/hives, dizziness, or high fever.',
    ];

    const fallbackNextSteps = [
      recentVitalsList.length === 0 ? 'Add your baseline height, weight, and blood pressure under Health Vitals.' : 'Continue tracking your weekly vitals in Health Vitals.',
      activeMedications.length > 0 ? 'Follow prescribed medication timings consistently without skipping doses.' : 'Upload any past prescriptions or lab reports to your Document Vault.',
      'Share your Patient ID (' + patient.patientId + ') only with trusted authorized doctors via Access Permissions.',
    ];

    const fallbackReply =
      activeConditions.length === 0 && activeMedications.length === 0
        ? `Hello ${patientName}! Your Medi Vault profile (${patient.patientId}) is active. Since you don't have documented chronic conditions or active prescriptions yet, focus on recording baseline vitals, uploading any past lab reports, and following preventive hydration, sleep, and nutrition habits.`
        : `Hello ${patientName}! Based on your Medi Vault records (${activeConditions.length} condition(s), ${activeMedications.length} active medication(s), and ${documentedAllergies.length} documented allergy notice(s)), keep tracking your vitals consistently, adhere strictly to prescribed timings, and stay alert to your allergy cautions.`;

    const payload =
      geminiResult.usedGemini && geminiResult.data
        ? {
            reply: geminiResult.data.reply || fallbackReply,
            dailyCareSuggestions: Array.isArray(geminiResult.data.dailyCareSuggestions)
              ? geminiResult.data.dailyCareSuggestions
              : fallbackSuggestions,
            warningSignsToWatch: Array.isArray(geminiResult.data.warningSignsToWatch)
              ? geminiResult.data.warningSignsToWatch
              : fallbackWarnings,
            recommendedNextSteps: Array.isArray(geminiResult.data.recommendedNextSteps)
              ? geminiResult.data.recommendedNextSteps
              : fallbackNextSteps,
          }
        : {
            reply: fallbackReply,
            dailyCareSuggestions: fallbackSuggestions,
            warningSignsToWatch: fallbackWarnings,
            recommendedNextSteps: fallbackNextSteps,
          };

    res.status(200).json({
      success: true,
      data: {
        patientId: patient.patientId,
        patientName,
        aiProvider: geminiResult.provider,
        aiModel: geminiResult.model,
        generatedByGemini: geminiResult.usedGemini,
        ...payload,
        disclaimer:
          'Educational wellness guidance based on your Medi Vault records. Not a medical diagnosis or prescription change — always consult a qualified physician.',
      },
    });
  } catch (err) {
    next(err);
  }
};

// @desc    Return live Google Cloud Platform & Gemini AI integration telemetry
// @route   GET /api/ai/gcp-status
export const getCloudTelemetry = async (req, res, next) => {
  try {
    const gcp = getGcpStatus();
    const cloudSql = await getCloudSqlStatus();
    res.status(200).json({
      success: true,
      data: {
        ...gcp,
        services: {
          ...gcp.services,
          cloudSql: {
            name: 'Google Cloud SQL (MySQL 8.4)',
            configured: cloudSql.connected,
            status: cloudSql.status,
            database: cloudSql.database,
            instance: cloudSql.instance,
            rowCounts: cloudSql.rowCounts,
            lastSyncAt: cloudSql.lastSyncAt,
          },
        },
      },
    });
  } catch (err) {
    next(err);
  }
};
