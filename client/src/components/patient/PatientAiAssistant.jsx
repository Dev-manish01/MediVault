import React, { useState, useEffect } from 'react';
import { Sparkles, Send, X, ShieldAlert, CheckCircle2, HeartPulse, AlertTriangle, Cloud } from 'lucide-react';
import Button from '../common/Button';
import Modal from '../common/Modal';
import api from '../../services/api';
import toast from 'react-hot-toast';

export const PatientAiAssistant = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [guidance, setGuidance] = useState(null);

  const fetchGuidance = async (promptText = '', mode = 'guidance') => {
    setLoading(true);
    try {
      const res = await api.post('/ai/patient-assistant', {
        message: promptText,
        mode,
      });
      if (res.data.success) {
        setGuidance(res.data.data);
      }
    } catch (err) {
      toast.error(err.response?.data?.message || 'Unable to reach Medi Vault AI Care Assistant.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    const handleOpen = () => setIsOpen(true);
    window.addEventListener('open-medivault-ai-assistant', handleOpen);
    return () => window.removeEventListener('open-medivault-ai-assistant', handleOpen);
  }, []);

  useEffect(() => {
    if (isOpen && !guidance) {
      fetchGuidance('', 'guidance');
    }
  }, [isOpen]);

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!question.trim()) return;
    fetchGuidance(question.trim(), 'chat');
  };

  const quickPrompts = [
    'Give me personalized daily care suggestions',
    'Diet & exercise tips for my health profile',
    'Mujhe meri health aur diet ke liye guide karein (Hinglish)',
    'Allergy & medicine safety reminders',
  ];

  return (
    <>
      {/* Floating AI Care Guide Launcher */}
      <button
        onClick={() => setIsOpen(true)}
        className="no-print fixed bottom-5 right-5 z-40 inline-flex items-center gap-2.5 px-4 py-3 rounded-full bg-gradient-to-r from-medivault-900 via-medivault-800 to-cyan-600 text-white shadow-xl hover:shadow-2xl hover:scale-[1.03] transition-all cursor-pointer border border-cyan-400/40"
        title="Open Medi Vault AI Health Care Guide"
      >
        <Sparkles className="w-4 h-4 text-cyan-300 animate-pulse" />
        <span className="text-xs font-bold tracking-wide">AI Health Guide</span>
      </button>

      {/* AI Care Guide Modal */}
      {isOpen && (
        <Modal
          isOpen={isOpen}
          onClose={() => setIsOpen(false)}
          title="Medi Vault AI Health Care Assistant"
          subtitle="Personalized daily care suggestions based on your vitals, conditions, medications & allergies"
          maxWidth="max-w-2xl"
        >
          <div className="space-y-4 text-xs">
            {/* Ask Input */}
            <form onSubmit={handleSubmit} className="flex items-center gap-2 bg-slate-50 p-2.5 rounded-xl border border-slate-200">
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Ask about your diet, vitals, allergies, or wellness in English or Hinglish..."
                className="flex-1 text-xs rounded-lg border-slate-300 focus:border-medivault-500 focus:ring-medivault-500 bg-white"
              />
              <Button type="submit" variant="primary" size="sm" loading={loading} icon={Send}>
                Ask AI
              </Button>
            </form>

            {/* Quick Suggestion Chips */}
            <div className="flex flex-wrap gap-1.5">
              {quickPrompts.map((qp, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => {
                    setQuestion(qp);
                    fetchGuidance(qp, 'chat');
                  }}
                  className="px-2.5 py-1 rounded-full bg-cyan-50 hover:bg-cyan-100 text-cyan-800 border border-cyan-200/80 text-[11px] font-semibold transition cursor-pointer"
                >
                  {qp}
                </button>
              ))}
            </div>

            {loading && !guidance ? (
              <div className="py-10 text-center space-y-2 text-slate-500">
                <Sparkles className="w-6 h-6 text-cyan-500 animate-spin mx-auto" />
                <p>Analyzing your Medi Vault profile with Google Gemini AI...</p>
              </div>
            ) : guidance ? (
              <div className="space-y-4 max-h-[60vh] overflow-y-auto pr-1">
                {/* Provider Indicator */}
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-cyan-50 text-cyan-700 border border-cyan-200 font-semibold text-[11px]">
                    <Cloud className="w-3.5 h-3.5" />
                    {guidance.aiProvider} ({guidance.aiModel})
                  </span>
                  <span className="font-mono text-[11px] text-slate-500">{guidance.patientId}</span>
                </div>

                {/* Personalized Reply */}
                <div className="p-4 rounded-xl bg-gradient-to-br from-medivault-900 to-slate-900 text-white space-y-1.5 shadow-sm">
                  <div className="flex items-center gap-1.5 text-cyan-300 font-bold text-xs">
                    <HeartPulse className="w-4 h-4" />
                    Personalized Guidance for {guidance.patientName}
                  </div>
                  <p className="text-slate-100 leading-relaxed text-xs">{guidance.reply}</p>
                </div>

                {/* Daily Care Suggestions */}
                {guidance.dailyCareSuggestions?.length > 0 && (
                  <div className="space-y-2">
                    <h5 className="font-bold text-slate-900 text-sm">Recommended Daily Care Suggestions</h5>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                      {guidance.dailyCareSuggestions.map((item, i) => (
                        <div key={i} className="p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 space-y-1">
                          <strong className="text-emerald-900 flex items-center gap-1.5 text-xs">
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                            {item.category}
                          </strong>
                          <p className="text-slate-700 leading-relaxed text-[11px]">{item.advice}</p>
                        </div>
                      ))}
                    </div>
                  </div>
                )}

                {/* Next Steps */}
                {guidance.recommendedNextSteps?.length > 0 && (
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-1.5">
                    <strong className="text-slate-900 block text-xs">Suggested Next Steps in Medi Vault:</strong>
                    <ul className="list-disc pl-4 space-y-1 text-slate-600 text-[11px]">
                      {guidance.recommendedNextSteps.map((step, i) => (
                        <li key={i}>{step}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Warning Signs */}
                {guidance.warningSignsToWatch?.length > 0 && (
                  <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 space-y-1 text-rose-900">
                    <strong className="flex items-center gap-1.5 text-xs">
                      <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0" />
                      When to Seek Immediate Doctor Care:
                    </strong>
                    <ul className="list-disc pl-4 space-y-0.5 text-[11px]">
                      {guidance.warningSignsToWatch.map((w, i) => (
                        <li key={i}>{w}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Medical Disclaimer */}
                <div className="p-3 bg-amber-50 border border-amber-200 rounded-xl flex items-start gap-2 text-amber-900 text-[11px]">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <p>{guidance.disclaimer}</p>
                </div>
              </div>
            ) : null}
          </div>
        </Modal>
      )}
    </>
  );
};

export default PatientAiAssistant;
